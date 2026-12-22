// End-to-end tests: each one sets bosun up in a temporary project and runs the script the way a person would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'bosun.ts');
const ENV = { ...process.env, BOSUN_NO_GH: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };
delete (ENV as any).LINEAR_API_KEY;
delete (ENV as any).GITHUB_ACTIONS;

interface Result { code: number; out: string; err: string }

class Project {
  dir = mkdtempSync(join(tmpdir(), 'bosun-test-'));
  constructor(initArgs: string[] = []) {
    this.git('init', '-q', '-b', 'main');
    const r = this.source('init', ...initArgs);
    assert.equal(r.code, 0, r.err);
  }
  git(...a: string[]) { return execFileSync('git', a, { cwd: this.dir, env: ENV, encoding: 'utf8' }); }
  private exec(script: string, a: string[]): Result {
    const r = spawnSync(process.execPath, [script, ...a], { cwd: this.dir, env: ENV, encoding: 'utf8' });
    return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
  }
  /** The script in the bosun repository (only `init` needs it). */
  source(...a: string[]) { return this.exec(SOURCE, a); }
  /** The copy `init` put into the project. */
  run(...a: string[]) { return this.exec(join(this.dir, 'tools', 'bosun', 'bosun.ts'), a); }
  write(path: string, text: string) { const f = join(this.dir, path); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); }
  read(path: string) { return readFileSync(join(this.dir, path), 'utf8'); }
  has(path: string) { return existsSync(join(this.dir, path)); }
  config(change: (c: any) => void) { const c = JSON.parse(this.read('.bosun/config.json')); change(c); this.write('.bosun/config.json', JSON.stringify(c, null, 2)); }
  commit(msg: string) { this.git('add', '-A'); this.git('commit', '-q', '-m', msg); }
  done() { rmSync(this.dir, { recursive: true, force: true }); }
}

const EPIC = `---
id: E01
title: Orders
prefix: ORD
criteria_groups: [1]
modules: [orders]
depends_on: []
discussed: 2026-01-10
verified: null
---

# E01 · Orders

## Goal
A customer can place an order.

## Exit criteria
- An order placed in the shop appears in the back office.

## Discussion
- **G1** Are gift orders in? → No. (developer, 2026-01-10)
`;

const DECISION = `---
id: ADR-001
title: Orders are written in one transaction
kind: engineering
status: decided
date: 2026-01-05
scope: [orders]
---

# ADR-001 · Orders are written in one transaction

## Decision
An order and its lines are written in one transaction.

## Consequences
- **C1** A failed line rolls the whole order back.
`;

const task = (id: string, title: string, extra: string, ac: string, applied = '- **ADR-001** One transaction per order.') => `---
id: ${id}
title: ${title}
epic: E01
kind: code
area: backend
status: todo
owner: null
touches: [orders]
criteria: ["1.1"]
refs: ["01 §2 Orders"]
${extra}---

# ${id} · ${title}

## Context
Why.

## Decisions applied
${applied}

## Requirements
- Build it.

## Acceptance criteria
${ac}
`;

const AC1 = '- [ ] **AC1** · 1.1 · unit — A valid order is saved with its lines.\n- [ ] **AC2** · ADR-001/C1 · unit — A failed line → nothing is saved.';

const PLAN = `---
task: ORD-01
files: [src/orders.ts]
---

# Plan · ORD-01

### Step 1 · AC1, AC2 · Save the order

## Ledger
`;

/** A project with one epic, one decided decision, a criteria file, an architecture doc and two chained tasks. */
function shop(): Project {
  const p = new Project(['--name', 'Demo shop']);
  p.write('docs/delivery/epics/E01-orders/EPIC.md', EPIC);
  p.write('docs/decisions/engineering/ADR-001-one-transaction.md', DECISION);
  p.write('docs/delivery/sources/criteria.tsv', '# group\tpart\ttitle\tid\ttext\n1\tA\tOrders\t1.1\tA customer can place an order\n1\tA\tOrders\t1.2\tA customer can cancel an order\n');
  p.write('docs/architecture/01-overview.md', '# Overview\n\n## 2. Orders\n\nOrders live in the orders module.\n\n## 3. Other\n\nElsewhere.\n');
  p.write('docs/delivery/epics/E01-orders/ORD-01-place-order.md', task('ORD-01', 'Place an order', 'produces: ["table:orders.orders"]\n', AC1));
  p.write('docs/delivery/epics/E01-orders/ORD-02-cancel-order.md', task('ORD-02', 'Cancel an order', 'blocked_by: [ORD-01]\nconsumes: ["table:orders.orders"]\n', '- [ ] **AC1** · 1.2 · unit — A cancelled order is never shipped.'));
  p.commit('plan');
  return p;
}

test('help runs without a project, other commands ask for init', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bosun-empty-'));
  const run = (...a: string[]) => spawnSync(process.execPath, [SOURCE, ...a], { cwd: dir, env: ENV, encoding: 'utf8' });
  assert.match(run().stdout, /bosun — delivery planning helper/);
  const r = run('check');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /bosun init/);
  rmSync(dir, { recursive: true, force: true });
});

test('init sets up an empty project and is safe to run twice', () => {
  const p = new Project(['--name', 'Demo shop', '--linear']);
  for (const f of ['.bosun/config.json', 'tools/bosun/bosun.ts', '.claude/skills/bosun/SKILL.md', '.claude/skills/bosun/references/work.md',
    '.claude/agents/bosun-implementer.md', '.claude/agents/bosun-reviewer.md', 'docs/delivery/README.md', 'docs/delivery/_templates/task.md',
    'docs/delivery/epics/.gitkeep', 'docs/decisions/engineering/.gitkeep', '.claude/settings.json', 'CLAUDE.md', '.github/workflows/linear-sync.yml']) assert.ok(p.has(f), f);
  const cfg = JSON.parse(p.read('.bosun/config.json'));
  assert.equal(cfg.project.name, 'Demo shop');
  assert.equal(cfg.git.base, 'main');
  assert.match(p.read('.gitignore'), /\.bosun\/work\//);
  assert.match(p.read('.claude/settings.json'), /bosun\.ts\\" session-start/);
  assert.match(p.read('.github/workflows/linear-sync.yml'), /branches: \[main\]/);
  assert.equal(p.run('check').code, 0);
  assert.match(p.run('next').out, /Nothing is ready/);

  p.write('CLAUDE.md', p.read('CLAUDE.md') + '\nMy own rule.\n');
  p.config(c => { c.project.name = 'Renamed'; });
  const again = p.source('init');
  assert.equal(again.code, 0);
  assert.doesNotMatch(again.out, /^(created|updated)/m);
  assert.equal(JSON.parse(p.read('.bosun/config.json')).project.name, 'Renamed');
  assert.match(p.read('CLAUDE.md'), /My own rule/);
  assert.equal(p.read('.gitignore').match(/# bosun:/g)!.length, 1);
  p.done();
});

test('init keeps what the project already has', () => {
  const p = new Project();
  const q = mkdtempSync(join(tmpdir(), 'bosun-test-'));
  writeFileSync(join(q, '.gitignore'), 'node_modules\n');
  mkdirSync(join(q, '.claude'));
  writeFileSync(join(q, '.claude', 'settings.json'), JSON.stringify({ model: 'x', hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }));
  writeFileSync(join(q, 'CLAUDE.md'), '# Mine\n');
  const r = spawnSync(process.execPath, [SOURCE, 'init'], { cwd: q, env: ENV, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(join(q, '.gitignore'), 'utf8'), /^node_modules\n\n# bosun:/);
  const s = JSON.parse(readFileSync(join(q, '.claude', 'settings.json'), 'utf8'));
  assert.equal(s.model, 'x');
  assert.equal(s.hooks.SessionStart.length, 2);
  assert.match(readFileSync(join(q, 'CLAUDE.md'), 'utf8'), /^# Mine\n\n<!-- bosun -->/);
  rmSync(q, { recursive: true, force: true });
  p.done();
});

test('init follows custom folders from an existing config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bosun-test-'));
  mkdirSync(join(dir, '.bosun'));
  writeFileSync(join(dir, '.bosun', 'config.json'), JSON.stringify({ paths: { delivery: 'plan', decisions: 'plan/decisions' } }));
  const r = spawnSync(process.execPath, [SOURCE, 'init'], { cwd: dir, env: ENV, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(dir, 'plan', '_templates', 'task.md')));
  assert.ok(existsSync(join(dir, 'plan', 'decisions', 'engineering')));
  assert.match(readFileSync(join(dir, '.claude', 'skills', 'bosun', 'SKILL.md'), 'utf8'), /`plan\/README\.md`/);
  assert.match(readFileSync(join(dir, '.gitignore'), 'utf8'), /^plan\/BOARD\.md$/m);
  rmSync(dir, { recursive: true, force: true });
});

test('check, next, show and epic read the plan', () => {
  const p = shop();
  const c = p.run('check');
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /0 error\(s\)/);

  const n = p.run('next');
  assert.match(n.out, /Ready: 1 task\(s\)/);
  assert.match(n.out, /ORD-01 {2}Place an order {2}\[code\/backend\]/);
  assert.match(n.out, /frees 1 task\(s\) right away/);
  assert.match(n.out, /ORD-02 {2}Cancel an order {2}— waits on ⛔ ORD-01/);
  assert.match(p.run('next', 'frontend').out, /Nothing is ready in frontend/);

  const s = p.run('show', 'ORD-01');
  assert.match(s.out, /state: 🟢 ready/);
  assert.match(s.out, /✓ ADR-001 {2}Orders are written in one transaction {2}\[decided\]/);
  assert.match(s.out, /1\.1 {2}A customer can place an order/);
  assert.equal(p.run('show', 'NOPE-1').code, 1);

  const e = p.run('epic', 'E01');
  assert.match(e.out, /requirements criteria of its groups: 2\/2 traced/);
  assert.match(p.run('epic').out, /E01 +0\/2/);
  assert.match(p.run('affected', 'ADR-001').out, /same modules \(orders\), not linked yet[^\n]*\n {2}ORD-01/);
  const states = JSON.parse(p.run('json').out);
  assert.equal(states['ORD-02'].phase, 'waiting');
  p.done();
});

test('check reports broken links, AC format and vague wording', () => {
  const p = shop();
  p.write('docs/delivery/epics/E01-orders/ORD-03-bad.md', task('ORD-03', 'Bad task', 'blocked_by: [ORD-99]\nwaits_on: [ADR-777]\n', '- [ ] **AC1** · 9.9 · guess — It works correctly.'));
  const c = p.run('check');
  assert.equal(c.code, 1);
  assert.match(c.out, /blocked_by: unknown task ORD-99/);
  assert.match(c.out, /waitsOn: unknown decision ADR-777/);
  assert.match(c.out, /unknown trace "9\.9"/);
  assert.match(c.out, /verify "guess" must be one of/);
  assert.match(c.out, /vague wording "correctly"/);
  p.done();
});

test('gates: breakdown, take, plan and done', () => {
  const p = shop();
  assert.match(p.run('gate', 'breakdown', 'E01').out, /gate breakdown E01: PASS/);
  assert.match(p.run('gate', 'take', 'ORD-01').out, /gate take ORD-01: PASS/);
  const blocked = p.run('gate', 'take', 'ORD-02');
  assert.equal(blocked.code, 1);
  assert.match(blocked.out, /⛔ ORD-01/);

  const noPlan = p.run('gate', 'plan', 'ORD-01');
  assert.equal(noPlan.code, 1);
  assert.match(noPlan.out, /no plan: write docs\/delivery\/epics\/E01-orders\/plans\/ORD-01\.md/);
  p.write('docs/delivery/epics/E01-orders/plans/ORD-01.md', PLAN);
  assert.match(p.run('gate', 'plan', 'ORD-01').out, /plan covers every AC \(1 steps, 1 files\)[\s\S]*PASS/);

  const early = p.run('gate', 'done', 'ORD-01');
  assert.equal(early.code, 1);
  assert.match(early.out, /AC1: verify unit needs evidence/);
  p.write('src/orders.test.ts', '');
  p.write('docs/delivery/epics/E01-orders/ORD-01-place-order.md', task('ORD-01', 'Place an order', 'produces: ["table:orders.orders"]\n',
    '- [x] **AC1** · 1.1 · unit — A valid order is saved with its lines.\n  → test: src/orders.test.ts "saves"\n- [x] **AC2** · ADR-001/C1 · unit — A failed line → nothing is saved.\n  → test: src/orders.test.ts "rolls back"'));
  const ok = p.run('gate', 'done', 'ORD-01');
  assert.equal(ok.code, 0, ok.out);

  p.config(c => { c.gates.discuss = false; });
  assert.match(p.run('gate', 'breakdown', 'E01').out, /discuss gate is off in \.bosun\/config\.json/);
  p.done();
});

test('ledger: entries, rulings and promotion block done until a decision exists', () => {
  const p = shop();
  assert.match(p.run('ledger', 'ORD-01').out, /no plan yet/);
  p.write('docs/delivery/epics/E01-orders/plans/ORD-01.md', PLAN);
  assert.equal(p.run('ledger', 'ORD-01', '--add', 'implementer · step 1 done').code, 0);
  assert.equal(p.run('ledger', 'ORD-01', '--ruling', 'Orders get their own table', '--architectural').code, 0);
  const l = p.run('ledger', 'ORD-01');
  assert.match(l.out, /implementer · step 1 done/);
  assert.match(l.out, /\*\*R1\*\* · architectural · \d{4}-\d\d-\d\d · Orders get their own table/);
  assert.match(l.out, /still to promote[^\n]*R1/);
  assert.match(p.run('gate', 'done', 'ORD-01').out, /architectural rulings not promoted to a decision: R1/);
  assert.equal(p.run('ledger', 'ORD-01', '--promote', 'R1', '--to', 'ADR-999').code, 1);
  assert.equal(p.run('ledger', 'ORD-01', '--promote', 'R1', '--to', 'ADR-001').code, 0);
  assert.match(p.read('docs/delivery/epics/E01-orders/plans/ORD-01.md'), /Orders get their own table → ADR-001/);
  assert.match(p.run('gate', 'done', 'ORD-01').out, /no unpromoted architectural rulings/);
  p.done();
});

test('brief, review-pack and pr-body carry the decision rules, the cited section and the wording rules', () => {
  const p = shop();
  p.config(c => { c.language = { title: 'Shop wording', forbidden: ['cheap', 'bargain'], preferred: ['order'] }; });
  assert.match(p.run('brief', 'ORD-01').out, /wrote \.bosun\/work\/ORD-01\/brief\.md/);
  const b = p.read('.bosun/work/ORD-01/brief.md');
  assert.match(b, /### ADR-001 · Orders are written in one transaction \[decided\]/);
  assert.match(b, /\*\*C1\*\* A failed line rolls the whole order back/);
  assert.match(b, /### 01 §2 Orders — docs\/architecture\/01-overview\.md › 2\. Orders\n\nOrders live in the orders module\./);
  assert.match(b, /\*\*1\.1\*\* A customer can place an order/);
  assert.match(b, /## Shop wording\n\nUse in copy, code and names: order\.\nCopy, code and names never say: cheap, bargain\./);
  assert.match(b, /Branch: `task\/ORD-01-…`/);

  p.run('brief', 'E01');
  const eb = p.read('.bosun/work/E01/brief.md');
  assert.match(eb, /New task files: `\.bosun\/staging\/E01\/docs\/delivery\/epics\/E01-orders\/<ID>-<slug>\.md`/);
  assert.match(eb, /the next free one is ORD-03/);
  assert.match(eb, /New decisions: `\.bosun\/staging\/E01\/docs\/decisions\/engineering\/`/);

  p.run('review-pack', 'ORD-01');
  const r = p.read('.bosun/work/ORD-01/review-pack.md');
  assert.match(r, /\*\*AC2\*\* · ADR-001\/C1 · unit/);
  assert.match(r, /never say: cheap, bargain/);
  assert.match(p.run('pr-body', 'ORD-01').out, /Decisions applied: ADR-001/);

  p.config(c => { c.language = { forbidden: [], preferred: [] }; });
  p.run('review-pack', 'ORD-01');
  assert.doesNotMatch(p.read('.bosun/work/ORD-01/review-pack.md'), /never say/);
  p.done();
});

test('a task branch claims the task; conflicts, standup and session-start see it', () => {
  const p = shop();
  p.git('checkout', '-q', '-b', 'task/ORD-01-place-order');
  p.write('docs/delivery/epics/E01-orders/plans/ORD-01.md', PLAN);
  p.write('src/orders.ts', 'export {};\n');
  p.commit('ORD-01 step 1');
  assert.match(p.run('show', 'ORD-01').out, /state: 🔨 in progress/);
  assert.match(p.run('next').out, /In flight \(local branches\): ORD-01/);
  assert.match(p.run('conflicts').out, /ORD-01: 1 file\(s\) from plan/);
  assert.match(p.run('gate', 'take', 'ORD-01').out, /claimed on this branch/);
  const s = p.run('session-start');
  assert.match(s.out, /^Demo shop delivery: run work through the \/bosun skill/);
  assert.match(s.out, /This checkout is on task\/ORD-01-place-order: ORD-01/);
  const st = p.run('standup', '--since', '1d');
  assert.match(st.out, /## In flight\n\n- ORD-01 Place an order/);
  assert.match(st.out, /New tasks: ORD-01, ORD-02/);
  assert.match(st.out, /Decisions changed: ADR-001 \[decided\]/);

  p.config(c => { c.git.branch_prefix = 'work/'; });
  assert.match(p.run('show', 'ORD-01').out, /state: 🟢 ready/);
  p.done();
});

test('next-id, reserve and staging', () => {
  const p = shop();
  assert.equal(p.run('next-id', 'ORD').out.trim(), 'ORD-03');
  assert.equal(p.run('next-id', 'E01', '2').out.trim(), 'ORD-03\nORD-04');
  assert.equal(p.run('next-id', 'ADR').out.trim(), 'ADR-002');
  assert.equal(p.run('next-id', 'Q').out.trim(), 'Q-001');
  assert.equal(p.run('next-id', 'ZZZ').code, 1);
  assert.equal(p.run('reserve', 'ADR', '1', '--for', 'E01').out.trim(), 'ADR-002');
  assert.equal(p.run('reserve', 'ADR', '1', '--for', 'E02').out.trim(), 'ADR-003');

  p.write('.bosun/staging/E01/docs/delivery/epics/E01-orders/ORD-03-refund.md', task('ORD-03', 'Refund an order', 'blocked_by: [ORD-02]\n', '- [ ] **AC1** · own · unit — A refund never exceeds the order total.'));
  assert.match(p.run('stage-list').out, /E01: 1 file\(s\)\n {2}new {6}docs\/delivery\/epics\/E01-orders\/ORD-03-refund\.md/);
  assert.doesNotMatch(p.run('json').out, /ORD-03/);
  assert.match(p.run('show', 'ORD-03', '--staging', 'E01').out, /Refund an order/);
  assert.equal(p.run('check', '--staging', 'E01').code, 0);
  assert.equal(p.run('stage-apply', 'E01').code, 0);
  assert.ok(p.has('docs/delivery/epics/E01-orders/ORD-03-refund.md'));
  assert.match(p.run('stage-list').out, /Nothing staged/);
  p.done();
});

test('generate writes the local summaries', () => {
  const p = shop();
  assert.equal(p.run('generate').code, 0);
  assert.match(p.read('docs/delivery/BOARD.md'), /\*\*2 tasks\*\* · 🟢 ready 1/);
  assert.match(p.read('docs/delivery/ROADMAP.md'), /ORD_01 --> ORD_02/);
  assert.match(p.read('docs/delivery/COVERAGE.md'), /# Coverage of the requirements\n\n\*\*2 of 2\*\*/);
  assert.match(p.read('docs/decisions/README.md'), /\[ADR-001\]\(engineering\/ADR-001-one-transaction\.md\)/);
  assert.equal(p.git('status', '--porcelain').trim(), '', 'generated files are ignored');
  p.done();
});

test('decision kinds, ID formats, traces and the requirements name come from the config', () => {
  const p = shop();
  p.config(c => {
    c.decisions.kinds = { product: { ids: ['P\\d+'], answered_by: 'product owner' }, engineering: { ids: ['ADR-\\d+'] } };
    c.requirements.name = 'PRD';
    c.requirements.traces = ['rule \\d+'];
  });
  p.write('docs/decisions/product/P7-free-shipping.md', '---\nid: P7\ntitle: Free shipping threshold\nkind: product\nstatus: open\ndate: 2026-01-06\nscope: [orders]\n---\n\n# P7\n\n## Consequences\n- **C1** Orders above the threshold ship free.\n');
  p.write('docs/delivery/epics/E01-orders/ORD-03-shipping.md', task('ORD-03', 'Ship for free', 'waits_on: [P7]\n', '- [ ] **AC1** · P7/C1 · unit — An order under the threshold is never free.\n- [ ] **AC2** · rule 4 · unit — A free order shows no shipping line.'));
  const c = p.run('check');
  assert.equal(c.code, 0, c.out);
  const n = p.run('next');
  assert.match(n.out, /ORD-03 {2}Ship for free {2}— waits on ⚖️ P7/);
  assert.match(n.out, /P7 {2}Free shipping threshold {2}\[product, open\] — holds 1 task\(s\) · product owner to answer/);
  assert.match(p.run('epic', 'E01').out, /PRD criteria of its groups/);

  // An ID that no kind allows is an error, and so is a trace the project did not configure.
  p.write('docs/decisions/engineering/X1-odd.md', '---\nid: X1\ntitle: Odd\nkind: engineering\nstatus: open\nscope: [all]\n---\n');
  p.config(cfg => { cfg.requirements.traces = []; });
  const bad = p.run('check');
  assert.equal(bad.code, 1);
  assert.match(bad.out, /id "X1" does not match the ID patterns of engineering decisions/);
  assert.match(bad.out, /AC2: unknown trace "rule 4" \(a PRD criterion/);
  p.done();
});

test('modules, vocabulary and broad scope come from the config', () => {
  const p = shop();
  p.config(c => { c.modules = ['billing']; c.vocab.areas = ['ops']; });
  const c = p.run('check');
  assert.equal(c.code, 1);
  assert.match(c.out, /touches: unknown module orders \(config modules\)/);
  assert.match(c.out, /scope: unknown module orders/);
  assert.match(c.out, /area must be one of ops/);

  p.config(cfg => { cfg.modules = ['orders']; cfg.vocab.areas = ['backend']; cfg.scope.broad = ['orders']; });
  assert.equal(p.run('check').code, 0);
  p.write('docs/decisions/engineering/ADR-002-logging.md', DECISION.replaceAll('ADR-001', 'ADR-002').replace('Orders are written in one transaction', 'Structured logs'));
  // Through a broad module a decision is "also in scope", not a must.
  assert.match(p.run('show', 'ORD-01').out, /Also in scope through orders[^\n]*\n[^\n]*\n {4}ADR-002 {2}Structured logs/);
  p.config(cfg => { cfg.scope.broad = []; });
  assert.match(p.run('show', 'ORD-01').out, /· ADR-002 {2}Structured logs {2}\[decided\] {2}— scope orders/);
  p.done();
});

test('the decisions epic is exempt from the discussion gate and named in planner briefs', () => {
  const p = shop();
  p.write('docs/delivery/epics/E00-decisions/EPIC.md', EPIC.replace('id: E01', 'id: E00').replace('prefix: ORD', 'prefix: DEC').replace('discussed: 2026-01-10', 'discussed: null').replace(/## Discussion[\s\S]*$/, ''));
  p.write('docs/delivery/epics/E00-decisions/DEC-01-pick-a-queue.md', task('DEC-01', 'Pick a queue', '', '- [ ] **AC1** · own · doc — The decision file lists the options.').replace('epic: E01', 'epic: E00').replace('kind: code', 'kind: decision'));
  assert.match(p.run('check').out, /broken down without a discussion: run \/bosun discuss E00/);
  p.config(c => { c.ids.decision_epic = 'E00'; });
  assert.doesNotMatch(p.run('check').out, /broken down without a discussion/);
  p.run('brief', 'E01');
  assert.match(p.read('.bosun/work/E01/brief.md'), /New decision and spike tasks \(E00\)[\s\S]*For shared IDs \(DEC, Q, ADR\)/);
  p.done();
});

test('config prints merged settings; sync linear refuses without a key and never runs by accident', () => {
  const p = shop();
  assert.equal(p.run('config', 'build.review_rounds').out.trim(), '3');
  assert.equal(p.run('config', 'linear.label').out.trim(), 'bosun');
  p.write('.bosun/config.json', '// a comment line\n{ "git": { "base": "trunk" } }\n');
  assert.equal(p.run('config', 'git.base').out.trim(), 'trunk');
  assert.equal(p.run('config', 'git.remote').out.trim(), 'origin');
  const dry = p.run('sync', 'linear', '--dry-run');
  assert.equal(dry.code, 1);
  assert.match(dry.err, /No LINEAR_API_KEY/);
  const real = p.run('sync', 'linear');
  assert.equal(real.code, 1);
  assert.match(real.err, /Not syncing to Linear from this checkout/);
  assert.equal(p.run('sync', 'jira').code, 1);
  const bad = p.run('frobnicate');
  assert.equal(bad.code, 1);
  assert.match(bad.err, /unknown command "frobnicate"/);
  p.done();
});

test('a broken pattern in the config is reported, not thrown', () => {
  const p = new Project();
  p.config(c => { c.ids.task = '[A-Z'; });
  const r = p.run('check');
  assert.equal(r.code, 1);
  assert.match(r.err, /\.bosun\/config\.json: ids\.task is not a valid pattern/);
  p.done();
});
