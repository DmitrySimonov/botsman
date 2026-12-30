// End-to-end tests: each one sets botsman up in a temporary project and runs the script the way a person would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { SOURCE, ENV, Project, EPIC, DECISION, task, AC1, PLAN, shop } from './helpers.ts';

test('the script runs in a project whose package.json says commonjs', () => {
  const p = new Project();
  p.write('package.json', '{ "name": "x", "type": "commonjs" }\n');
  const r = p.run('check');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /0 error\(s\)/);
  p.done();
});

test('help runs without a project, other commands ask for init', () => {
  const dir = mkdtempSync(join(tmpdir(), 'botsman-empty-'));
  const run = (...a: string[]) => spawnSync(process.execPath, [SOURCE, ...a], { cwd: dir, env: ENV, encoding: 'utf8' });
  assert.match(run().stdout, /botsman — delivery planning helper/);
  const r = run('check');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /botsman init/);
  rmSync(dir, { recursive: true, force: true });
});

test('init sets up an empty project and is safe to run twice', () => {
  const p = new Project(['--name', 'Demo shop', '--linear']);
  for (const f of ['.botsman/config.json', 'tools/botsman/botsman.mts', '.claude/skills/botsman/SKILL.md', '.claude/skills/botsman/references/work.md',
    '.claude/agents/botsman-implementer.md', '.claude/agents/botsman-reviewer.md', 'docs/delivery/README.md', 'docs/delivery/_templates/task.md',
    'docs/delivery/epics/.gitkeep', 'docs/decisions/engineering/.gitkeep', '.claude/settings.json', 'CLAUDE.md', '.github/workflows/linear-sync.yml']) assert.ok(p.has(f), f);
  const cfg = JSON.parse(p.read('.botsman/config.json'));
  assert.equal(cfg.project.name, 'Demo shop');
  assert.equal(cfg.git.base, 'main');
  assert.match(p.read('.gitignore'), /\.botsman\/work\//);
  assert.match(p.read('.claude/settings.json'), /botsman\.mts\\" session-start/);
  assert.match(p.read('.github/workflows/linear-sync.yml'), /branches: \[main\]/);
  assert.equal(p.run('check').code, 0);
  assert.match(p.run('next').out, /Nothing is ready/);

  p.write('CLAUDE.md', p.read('CLAUDE.md') + '\nMy own rule.\n');
  p.config(c => { c.project.name = 'Renamed'; });
  const again = p.source('init');
  assert.equal(again.code, 0);
  assert.doesNotMatch(again.out, /^(created|updated)/m);
  assert.equal(JSON.parse(p.read('.botsman/config.json')).project.name, 'Renamed');
  assert.match(p.read('CLAUDE.md'), /My own rule/);
  assert.equal(p.read('.gitignore').match(/# botsman:/g)!.length, 1);
  p.done();
});

test('init keeps what the project already has', () => {
  const p = new Project();
  const q = mkdtempSync(join(tmpdir(), 'botsman-test-'));
  writeFileSync(join(q, '.gitignore'), 'node_modules\n');
  mkdirSync(join(q, '.claude'));
  writeFileSync(join(q, '.claude', 'settings.json'), JSON.stringify({ model: 'x', hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }));
  writeFileSync(join(q, 'CLAUDE.md'), '# Mine\n');
  const r = spawnSync(process.execPath, [SOURCE, 'init'], { cwd: q, env: ENV, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(join(q, '.gitignore'), 'utf8'), /^node_modules\n\n# botsman:/);
  const s = JSON.parse(readFileSync(join(q, '.claude', 'settings.json'), 'utf8'));
  assert.equal(s.model, 'x');
  assert.equal(s.hooks.SessionStart.length, 2);
  assert.match(readFileSync(join(q, 'CLAUDE.md'), 'utf8'), /^# Mine\n\n<!-- botsman -->/);
  rmSync(q, { recursive: true, force: true });
  p.done();
});

test('init follows custom folders from an existing config', () => {
  const dir = mkdtempSync(join(tmpdir(), 'botsman-test-'));
  mkdirSync(join(dir, '.botsman'));
  writeFileSync(join(dir, '.botsman', 'config.json'), JSON.stringify({ paths: { delivery: 'plan', decisions: 'plan/decisions' } }));
  const r = spawnSync(process.execPath, [SOURCE, 'init'], { cwd: dir, env: ENV, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(dir, 'plan', '_templates', 'task.md')));
  assert.ok(existsSync(join(dir, 'plan', 'decisions', 'engineering')));
  assert.match(readFileSync(join(dir, '.claude', 'skills', 'botsman', 'SKILL.md'), 'utf8'), /`plan\/README\.md`/);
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
  const snap = JSON.parse(p.run('json').out);
  assert.equal(snap.schema, 1);
  assert.equal(snap.tasks.find((t: any) => t.id === 'ORD-02').phase, 'waiting');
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
  assert.match(p.run('gate', 'breakdown', 'E01').out, /discuss gate is off in \.botsman\/config\.json/);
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
  assert.match(p.run('brief', 'ORD-01').out, /wrote \.botsman\/work\/ORD-01\/brief\.md/);
  const b = p.read('.botsman/work/ORD-01/brief.md');
  assert.match(b, /### ADR-001 · Orders are written in one transaction \[decided\]/);
  assert.match(b, /\*\*C1\*\* A failed line rolls the whole order back/);
  assert.match(b, /### 01 §2 Orders — docs\/architecture\/01-overview\.md › 2\. Orders\n\nOrders live in the orders module\./);
  assert.match(b, /\*\*1\.1\*\* A customer can place an order/);
  assert.match(b, /## Shop wording\n\nUse in copy, code and names: order\.\nCopy, code and names never say: cheap, bargain\./);
  assert.match(b, /Branch: `task\/ORD-01-…`/);

  p.run('brief', 'E01');
  const eb = p.read('.botsman/work/E01/brief.md');
  assert.match(eb, /New task files: `\.botsman\/staging\/E01\/docs\/delivery\/epics\/E01-orders\/<ID>-<slug>\.md`/);
  assert.match(eb, /the next free one is ORD-03/);
  assert.match(eb, /New decisions: `\.botsman\/staging\/E01\/docs\/decisions\/engineering\/`/);

  p.run('review-pack', 'ORD-01');
  const r = p.read('.botsman/work/ORD-01/review-pack.md');
  assert.match(r, /\*\*AC2\*\* · ADR-001\/C1 · unit/);
  assert.match(r, /never say: cheap, bargain/);
  assert.match(p.run('pr-body', 'ORD-01').out, /Decisions applied: ADR-001/);

  p.config(c => { c.language = { forbidden: [], preferred: [] }; });
  p.run('review-pack', 'ORD-01');
  assert.doesNotMatch(p.read('.botsman/work/ORD-01/review-pack.md'), /never say/);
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
  assert.match(s.out, /^Demo shop delivery: run work through the \/botsman skill/);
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

  p.write('.botsman/staging/E01/docs/delivery/epics/E01-orders/ORD-03-refund.md', task('ORD-03', 'Refund an order', 'blocked_by: [ORD-02]\n', '- [ ] **AC1** · own · unit — A refund never exceeds the order total.'));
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
  assert.match(p.run('check').out, /broken down without a discussion: run \/botsman discuss E00/);
  p.config(c => { c.ids.decision_epic = 'E00'; });
  assert.doesNotMatch(p.run('check').out, /broken down without a discussion/);
  p.run('brief', 'E01');
  assert.match(p.read('.botsman/work/E01/brief.md'), /New decision and spike tasks \(E00\)[\s\S]*For shared IDs \(DEC, Q, ADR\)/);
  p.done();
});

test('config prints merged settings; sync linear refuses without a key and never runs by accident', () => {
  const p = shop();
  assert.equal(p.run('config', 'build.review_rounds').out.trim(), '3');
  assert.equal(p.run('config', 'linear.label').out.trim(), 'botsman');
  p.write('.botsman/config.json', '// a comment line\n{ "git": { "base": "trunk" } }\n');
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
  assert.match(r.err, /\.botsman\/config\.json: ids\.task is not a valid pattern/);
  p.done();
});

test('a small task skips the plan and needs one review round; the size has limits', () => {
  const p = shop();
  const file = 'docs/delivery/epics/E01-orders/ORD-01-place-order.md';
  p.write(file, task('ORD-01', 'Place an order', 'size: small\nproduces: ["table:orders.orders"]\n', AC1));
  assert.equal(p.run('check').code, 0);
  assert.match(p.run('show', 'ORD-01').out, /lane: small: no plan, at least 1 review round\(s\) in a build/);
  assert.match(p.run('show', 'ORD-02').out, /lane: standard: plan before code, at least 2 review round\(s\) in a build/);
  const plan = p.run('gate', 'plan', 'ORD-01');
  assert.equal(plan.code, 0, plan.out);
  assert.match(plan.out, /size small needs no plan/);
  assert.match(p.run('next').out, /\[code\/backend\/small\]/);

  p.write('src/orders.test.ts', '');
  p.write(file, task('ORD-01', 'Place an order', 'size: small\nproduces: ["table:orders.orders"]\n',
    '- [x] **AC1** · 1.1 · unit — A valid order is saved with its lines.\n  → test: src/orders.test.ts "saves"\n- [x] **AC2** · ADR-001/C1 · unit — A failed line → nothing is saved.\n  → test: src/orders.test.ts "rolls back"'));
  const done = p.run('gate', 'done', 'ORD-01');
  assert.equal(done.code, 0, done.out);

  p.config(c => { c.small.plan = true; });
  assert.equal(p.run('gate', 'plan', 'ORD-01').code, 1);
  p.config(c => { c.small.plan = false; c.small.max_ac = 1; });
  assert.match(p.run('check').out, /size is small but it has 2 AC/);
  p.write(file, task('ORD-01', 'Place an order', 'size: tiny\n', AC1));
  assert.match(p.run('check').out, /size must be one of small, standard/);
  p.done();
});

test('add writes one task with the next ID; the backlog epic takes one-off tasks without a discussion', () => {
  const p = shop();
  const a = p.run('add', 'E01', 'Fix the total: rounding', '--touches', 'orders', '--blocked-by', 'ORD-01');
  assert.equal(a.code, 0, a.err);
  assert.match(a.out, /created docs\/delivery\/epics\/E01-orders\/ORD-03-fix-the-total-rounding\.md/);
  const text = p.read('docs/delivery/epics/E01-orders/ORD-03-fix-the-total-rounding.md');
  assert.match(text, /^id: ORD-03$/m);
  assert.match(text, /^title: "Fix the total: rounding"$/m);
  assert.match(text, /^size: standard$/m);
  assert.match(text, /^touches: \[orders\]$/m);
  assert.match(text, /^blocked_by: \["ORD-01"\]$/m);
  assert.match(text, /^# ORD-03 · Fix the total: rounding$/m);
  assert.match(p.run('show', 'ORD-03').out, /⛔ ORD-01/);

  const none = p.run('add', 'Loose bug');
  assert.equal(none.code, 1);
  assert.match(none.err, /set ids\.backlog_epic/);
  assert.equal(p.run('add', 'E01', 'X', '--kind', 'nope').code, 1);

  p.write('docs/delivery/epics/E09-backlog/EPIC.md', EPIC.replace('id: E01', 'id: E09').replace('prefix: ORD', 'prefix: FIX').replace('discussed: 2026-01-10', 'discussed: null').replace(/## Discussion[\s\S]*$/, ''));
  p.config(c => { c.ids.backlog_epic = 'E09'; });
  const b = JSON.parse(p.run('add', 'Loose bug', '--json').out);
  assert.deepEqual([b.schema, b.id, b.size, b.file], [1, 'FIX-01', 'small', 'docs/delivery/epics/E09-backlog/FIX-01-loose-bug.md']);
  p.write(b.file, task('FIX-01', 'Loose bug', 'size: small\n', '- [ ] **AC1** · own · unit — The total is never off by a cent.').replace('epic: E01', 'epic: E09').replace('criteria: ["1.1"]\n', '').replace('refs: ["01 §2 Orders"]\n', ''));
  rmSync(join(p.dir, 'docs/delivery/epics/E01-orders/ORD-03-fix-the-total-rounding.md'));
  const c = p.run('check');
  assert.equal(c.code, 0, c.out);
  assert.doesNotMatch(c.out, /broken down without a discussion|no refs and no criteria/);
  const g = p.run('gate', 'take', 'FIX-01');
  assert.equal(g.code, 0, g.out);
  p.done();
});

test('an idle claim is reported, and taking it over needs the flag', () => {
  const p = shop();
  p.git('checkout', '-q', '-b', 'task/ORD-01-place-order');
  p.write('src/orders.ts', 'export {};\n');
  p.git('add', '-A');
  execFileSync('git', ['commit', '-q', '-m', 'ORD-01 step 1'], { cwd: p.dir, env: { ...ENV, GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z', GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z' } });
  p.git('checkout', '-q', 'main');
  const n = p.run('next');
  assert.match(n.out, /Idle claims \(7\+ days[^\n]*\n {2}ORD-01 {2}Place an order {2}— 🔨 in progress, task\/ORD-01-place-order, no activity for \d+ day\(s\)/);
  assert.match(p.run('standup', '--since', '1d').out, /- Idle claim: ORD-01/);
  assert.match(p.run('session-start').out, /Idle claims \(7\+ days\): ORD-01 \(\d+d\)/);
  const held = p.run('gate', 'take', 'ORD-01');
  assert.equal(held.code, 1);
  assert.match(held.out, /already in flight: task\/ORD-01-place-order, no activity for \d+ day\(s\)\. The claim is idle/);
  const over = p.run('gate', 'take', 'ORD-01', '--take-over');
  assert.equal(over.code, 0, over.out);
  assert.match(over.out, /taking over from task\/ORD-01-place-order/);

  p.config(c => { c.claims.stale_days = 100000; });
  assert.doesNotMatch(p.run('next').out, /Idle claims/);
  assert.match(p.run('gate', 'take', 'ORD-01', '--take-over').out, /under the limit of 100000 day\(s\)/);
  p.done();
});

test('--json carries the schema version; a config from a newer format is refused', () => {
  const p = shop();
  const n = JSON.parse(p.run('next', '--json').out);
  assert.deepEqual([n.schema, n.command, n.ready[0].id, n.ready[0].unlocks], [1, 'next', 'ORD-01', 1]);
  const g = p.run('gate', 'take', 'ORD-02', '--json');
  assert.equal(g.code, 1);
  assert.equal(JSON.parse(g.out).pass, false);
  const c = JSON.parse(p.run('check', '--json').out);
  assert.deepEqual([c.schema, c.errors], [1, 0]);
  assert.equal(JSON.parse(p.run('show', 'ORD-01', '--json').out).task.needs_plan, true);
  assert.equal(JSON.parse(p.run('epic', '--json').out).epics[0].counts.total, 2);
  assert.deepEqual(JSON.parse(p.run('conflicts', '--json').out).overlaps, []);
  assert.equal(JSON.parse(p.read('.botsman/config.json')).version, 1);

  p.config(c => { c.version = 2; });
  const r = p.run('check');
  assert.equal(r.code, 1);
  assert.match(r.err, /format version 2, and this script knows up to 1/);
  p.done();
});

const DONE_AC = '- [x] **AC1** · 1.1 · unit — A valid order is saved with its lines.\n  → test: src/orders.test.ts "saves"\n- [x] **AC2** · ADR-001/C1 · manual — A failed line → nothing is saved.\n  → manual: checked on staging by Test, 2026-01-12';

test('inbox groups what waits on a person, and the board page carries the same data', () => {
  const p = shop();
  p.write('docs/delivery/questions/Q-001-refund-window.md', '---\nid: Q-001\ntitle: How long is the refund window?\nstatus: open\nask: client\nblocks: [ORD-02]\n---\n\n# Q-001\n');
  p.write('docs/decisions/engineering/ADR-002-queue.md', DECISION.replace(/ADR-001/g, 'ADR-002').replace('status: decided', 'status: proposed').replace('Orders are written in one transaction', 'Which queue'));
  p.write('docs/delivery/epics/E01-orders/ORD-02-cancel-order.md', task('ORD-02', 'Cancel an order', 'blocked_by: [ORD-01]\nwaits_on: [ADR-002]\nconsumes: ["table:orders.orders"]\n', '- [ ] **AC1** · 1.2 · unit — A cancelled order is never shipped.'));
  const i = p.run('inbox');
  assert.match(i.out, /client:\n {2}Q-001 {2}How long is the refund window\? — answer it \(\/botsman answer Q-001\) {2}· holds 1 task\(s\)/);
  assert.match(i.out, /team:\n {2}ADR-002 {2}Which queue \[proposed\] — decide it/);
  assert.match(p.run('inbox', 'client').out, /^client:\n {2}Q-001[^\n]*\n$/);
  assert.match(p.run('inbox', 'nobody').out, /Nothing waits on nobody/);
  assert.equal(JSON.parse(p.run('inbox', '--json').out).items.length, 2);

  const b = p.run('board');
  assert.match(b.out, /wrote \.botsman\/work\/board\.html/);
  const html = p.read('.botsman/work/board.html');
  assert.match(html, /<title>Demo shop · board<\/title>/);
  const data = JSON.parse(html.match(/const D=(\{.*\});\n/)![1]);
  assert.deepEqual([data.schema, data.tasks.length, data.inbox.length, data.tasks.find((t: any) => t.id === 'ORD-01').rank], [1, 2, 2, 0]);
  assert.equal(JSON.parse(p.run('board', '--json').out).command, 'board');
  p.done();
});

test('IDs taken on a task branch are not handed out again, and next names tasks that exist only there', () => {
  const p = shop();
  p.git('checkout', '-q', '-b', 'task/ORD-03-refund');
  p.write('docs/delivery/epics/E01-orders/ORD-03-refund.md', task('ORD-03', 'Refund an order', '', AC1));
  p.write('docs/delivery/epics/E01-orders/ORD-01-place-order.md', task('ORD-01', 'Place an order', 'produces: ["table:orders.orders"]\n', AC1).replace('status: todo', 'status: done'));
  p.write('docs/delivery/questions/Q-001-x.md', '---\nid: Q-001\ntitle: X\nstatus: open\nask: team\nblocks: []\n---\n');
  p.commit('ORD-03 on a branch');
  p.git('checkout', '-q', 'main');
  assert.equal(p.has('docs/delivery/epics/E01-orders/ORD-03-refund.md'), false);
  assert.equal(p.run('next-id', 'ORD').out.trim(), 'ORD-04');
  assert.equal(p.run('next-id', 'Q').out.trim(), 'Q-002');
  assert.match(p.run('next').out, /Tasks that exist only on a branch[^\n]*\n {2}ORD-03 {2}task\/ORD-03-refund:docs\/delivery\/epics\/E01-orders\/ORD-03-refund\.md/);
  assert.deepEqual(JSON.parse(p.run('next', '--json').out).branch_only.map((x: any) => x.id), ['ORD-03']);
  p.git('branch', '-m', 'task/ORD-03-refund', 'task/ORD-01-place-order');
  assert.match(p.run('show', 'ORD-01').out, /on its branch task\/ORD-01-place-order the task is already done: it waits for the merge/);
  p.done();
});

test('evidence lists the tests behind done work and runs them again', () => {
  const p = shop();
  p.write('src/orders.test.ts', '');
  p.write('docs/delivery/epics/E01-orders/ORD-01-place-order.md', task('ORD-01', 'Place an order', 'produces: ["table:orders.orders"]\n', DONE_AC).replace('status: todo', 'status: done'));
  const list = p.run('evidence', 'E01');
  assert.equal(list.code, 0, list.out);
  assert.match(list.out, /Evidence of E01 \(1 done task\(s\)\): 1 test file\(s\), 1 other evidence line\(s\)/);
  assert.match(list.out, /· src\/orders\.test\.ts {2}— ORD-01\/AC1/);
  const noCmd = p.run('evidence', 'E01', '--run');
  assert.equal(noCmd.code, 1);
  assert.match(noCmd.err, /needs config verify\.test_command/);
  p.config(c => { c.verify.test_command = 'test -f {file}'; });
  assert.match(p.run('evidence', 'E01', '--run').out, /✓ src\/orders\.test\.ts[\s\S]*All 1 file\(s\) pass/);
  p.config(c => { c.verify.test_command = 'echo broken >&2; false # {file}'; });
  const bad = p.run('evidence', 'ORD-01', '--run', '--json');
  assert.equal(bad.code, 1);
  assert.deepEqual([JSON.parse(bad.out).files[0].result, JSON.parse(bad.out).files[0].output], ['fail', 'broken']);
  rmSync(join(p.dir, 'src/orders.test.ts'));
  const gone = p.run('evidence', 'E01');
  assert.equal(gone.code, 1);
  assert.match(gone.out, /✖ missing src\/orders\.test\.ts/);
  p.done();
});

test('sync github creates, updates and closes issues through gh, one way', () => {
  const p = new Project(['--name', 'Demo shop', '--github']);
  assert.ok(p.has('.github/workflows/github-sync.yml'));
  assert.match(p.read('.github/workflows/github-sync.yml'), /branches: \[main\][\s\S]*startsWith\(github\.event\.ref, 'task\/'\)/);
  p.write('docs/delivery/epics/E01-orders/EPIC.md', EPIC);
  p.write('docs/decisions/engineering/ADR-001-one-transaction.md', DECISION);
  p.write('docs/delivery/epics/E01-orders/ORD-01-place-order.md', task('ORD-01', 'Place an order', '', AC1));
  p.write('docs/delivery/epics/E01-orders/ORD-02-cancel-order.md', task('ORD-02', 'Cancel an order', 'blocked_by: [ORD-01]\n', AC1));
  assert.match(p.run('sync', 'github', '--dry-run').err, /mirror is off/);
  p.config(c => { c.github.issues = true; });

  // A stand-in for gh: it logs every call and answers from a file of issues.
  const bin = join(p.dir, '.fakebin'); mkdirSync(bin);
  const log = join(bin, 'calls.jsonl'), issues = join(bin, 'issues.json');
  writeFileSync(issues, '[]');
  writeFileSync(join(bin, 'gh'), `#!/usr/bin/env node
const fs = require('fs'); const a = process.argv.slice(2);
const body = a.includes('-') ? fs.readFileSync(0, 'utf8') : '';
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ a, body }) + '\\n');
if (a[0] === 'pr') console.log('[]');
else if (a[0] === 'issue' && a[1] === 'list') console.log(fs.readFileSync(${JSON.stringify(issues)}, 'utf8'));
else if (a[0] === 'issue' && a[1] === 'create') console.log('https://github.com/acme/shop/issues/7');
`);
  chmodSync(join(bin, 'gh'), 0o755);
  const env: any = { ...ENV, PATH: `${bin}:${process.env.PATH}`, GITHUB_ACTIONS: 'true' };
  delete env.BOTSMAN_NO_GH;
  const sync = (...a: string[]) => { const r = spawnSync(process.execPath, [join(p.dir, 'tools', 'botsman', 'botsman.mts'), 'sync', 'github', ...a], { cwd: p.dir, env, encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(c => c.a[0] !== 'pr');

  const dry = sync('--dry-run');
  assert.equal(dry.code, 0, dry.err);
  assert.match(dry.out, /Would change 2 issue\(s\):\n {2}ORD-01 {2}create\n {2}ORD-02 {2}create/);
  assert.deepEqual(calls().map(c => c.a.slice(0, 2).join(' ')), ['issue list']);

  writeFileSync(log, '');
  const first = sync();
  assert.equal(first.code, 0, first.out + first.err);
  assert.match(first.out, /2 of 2 issue\(s\) synced/);
  const created = calls().filter(c => c.a[0] === 'issue' && c.a[1] === 'create');
  assert.equal(created.length, 2);
  assert.deepEqual(created[0].a.slice(2, 4), ['--title', 'ORD-01 · Place an order']);
  assert.ok(['botsman', 'epic:E01', 'state:ready'].every(l => created[0].a.includes(l)));
  assert.ok(created[1].a.includes('state:waiting'));
  assert.match(created[0].body, /### Acceptance criteria[\s\S]*botsman sync github[\s\S]*`botsman:ORD-01:[0-9a-f]{10}`/);
  assert.ok(calls().some(c => c.a[0] === 'label' && c.a.includes('state:ready')));

  // Second run: ORD-01 is unchanged, ORD-02 was dropped, and an issue for a task that left the repo is closed.
  writeFileSync(issues, JSON.stringify([
    { number: 7, title: 'ORD-01 · Place an order', body: created[0].body, state: 'OPEN', labels: [{ name: 'botsman' }, { name: 'epic:E01' }, { name: 'state:ready' }] },
    { number: 8, title: 'ORD-02 · Cancel an order', body: created[1].body, state: 'OPEN', labels: [{ name: 'botsman' }, { name: 'epic:E01' }, { name: 'state:waiting' }] },
    { number: 9, title: 'ORD-09 · Gone', body: 'x\n`botsman:ORD-09:0123456789`', state: 'OPEN', labels: [{ name: 'botsman' }] },
    { number: 10, title: 'Not ours', body: 'a person wrote this', state: 'OPEN', labels: [{ name: 'botsman' }] },
  ]));
  p.write('docs/delivery/epics/E01-orders/ORD-02-cancel-order.md', task('ORD-02', 'Cancel an order', 'blocked_by: [ORD-01]\n', AC1).replace('status: todo', 'status: dropped'));
  writeFileSync(log, '');
  const second = sync();
  assert.equal(second.code, 0, second.out + second.err);
  const did = calls().filter(c => c.a[0] === 'issue' && c.a[1] !== 'list').map(c => c.a.slice(1, 3).join(' '));
  assert.deepEqual(did, ['edit 8', 'close 8', 'close 9']);
  const edit = calls().find(c => c.a[1] === 'edit')!;
  assert.deepEqual(edit.a.slice(edit.a.indexOf('--remove-label')), ['--remove-label', 'state:waiting']);
  assert.ok(calls().find(c => c.a[1] === 'close' && c.a[2] === '8')!.a.includes('not planned'));
  p.done();
});

test('version matches the package and the plugin; uninstall lists first, removes on --yes and keeps the plan', () => {
  const root = join(dirname(SOURCE), '..');
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const plugin = JSON.parse(readFileSync(join(root, '.claude-plugin', 'plugin.json'), 'utf8'));
  const p = shop();
  assert.equal(p.run('version').out.trim(), pkg.version);
  assert.equal(plugin.version, pkg.version);
  assert.match(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), new RegExp(`^## ${pkg.version.replace(/\\./g, '\\\\.')} `, 'm'));

  p.write('CLAUDE.md', '# Mine\n\nMy own rules.\n');
  p.write('.gitignore', 'node_modules/\n');
  rmSync(join(p.dir, '.claude', 'settings.json'));
  p.write('.claude/settings.json', JSON.stringify({ permissions: { allow: ['Bash(ls)'] } }));
  assert.equal(p.source('init').code, 0);
  assert.match(p.read('CLAUDE.md'), /<!-- botsman -->[\s\S]*<!-- \/botsman -->\n$/);

  const list = p.run('uninstall');
  assert.equal(list.code, 0);
  assert.match(list.out, /This would remove botsman[\s\S]*delete tools\/botsman[\s\S]*remove the SessionStart hook in \.claude\/settings\.json[\s\S]*remove the botsman section in CLAUDE\.md[\s\S]*Run it again with --yes/);
  assert.ok(p.has('tools/botsman/botsman.mts'));

  const gone = p.run('uninstall', '--yes');
  assert.equal(gone.code, 0, gone.err);
  for (const f of ['tools/botsman', '.claude/skills/botsman', '.claude/agents/botsman-implementer.md']) assert.equal(p.has(f), false, f);
  assert.equal(p.read('CLAUDE.md'), '# Mine\n\nMy own rules.\n');
  assert.equal(p.read('.gitignore'), 'node_modules/\n');
  assert.deepEqual(JSON.parse(p.read('.claude/settings.json')), { permissions: { allow: ['Bash(ls)'] } });
  assert.match(gone.out, /Kept, because they are your plan and not the tool: \.botsman\/config\.json, docs\/delivery\/, docs\/decisions\//);
  assert.ok(p.has('docs/delivery/epics/E01-orders/ORD-01-place-order.md'));
  p.done();
});

test('intake reports what is missing, scaffolds the documents and criteria add takes the next IDs', () => {
  const p = new Project(['--name', 'Shop']);
  assert.match(p.run('intake').out, /Requirements  none[\s\S]*Next: Nothing is written down about what to build: \/botsman intake/);
  assert.match(p.run('session-start').out, /No epics yet\. Nothing is written down/);

  assert.match(p.run('intake', '--scaffold', '--architecture').out, /created  docs\/delivery\/sources\/requirements\.md\ncreated  docs\/architecture\/overview\.md/);
  assert.match(p.read('docs/delivery/sources/requirements.md'), /^# Shop · Requirements/);
  assert.match(p.run('intake', '--scaffold').out, /kept     docs\/delivery\/sources\/requirements\.md/);
  assert.match(p.run('intake').out, /empty: Problem, Users, Scenarios, In scope, Out of scope, Constraints, Done means/);

  const filled = p.read('docs/delivery/sources/requirements.md').replace(/<!--[\s\S]*?-->/g, 'Filled in.').replace(/(## Open points\n)Filled in\./, '$1- [ ] Refund window (ask the client)\n- [x] Currency: EUR');
  p.write('docs/delivery/sources/requirements.md', filled);
  const mid = p.run('intake');
  assert.match(mid.out, /every section is filled\n\s+open: Refund window \(ask the client\)\n/);
  assert.doesNotMatch(mid.out, /Currency/);
  assert.match(mid.out, /Next: Turn the requirements into criteria/);

  assert.match(p.run('criteria', 'add', 'Checkout', 'A customer pays by card', 'A failed payment keeps the cart').out, /added 1\.1  \[Checkout\] A customer pays by card\nadded 1\.2/);
  assert.match(p.run('criteria', 'add', 'Catalog', 'Teas are listed\tby kind').out, /added 2\.1  \[Catalog\] Teas are listed by kind/);
  assert.match(p.run('criteria', 'add', 'checkout', 'A receipt is emailed').out, /added 1\.3/);
  assert.equal(p.run('criteria', 'add', '9', 'x').code, 1);
  assert.equal(p.run('criteria', 'add', 'Checkout').code, 1);
  assert.deepEqual(p.read('docs/delivery/sources/criteria.tsv').split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split('\t')[3]), ['1.1', '1.2', '1.3', '2.1']);
  const j = JSON.parse(p.run('intake', '--json').out);
  assert.equal(j.criteria.count, 4);
  assert.deepEqual(j.requirements.open_points, ['Refund window (ask the client)']);
  assert.match(j.next, /ready for the epics: \/botsman discover/);
  assert.equal(p.run('check').code, 0);
  p.done();
});

test('epic add takes the next epic ID, guards prefixes and groups, and the brief of an epic with tasks lists them', () => {
  const p = shop();
  const crit = JSON.parse(p.run('criteria', 'add', 'Returns', 'A customer returns an order within 14 days', '--json').out).added[0];
  const g = crit.group;
  assert.match(p.run('epic', 'add', 'Orders two', '--prefix', 'OTW', '--groups', '1').err, /group 1 already belongs to E01/);
  const made = p.run('epic', 'add', 'Returns and refunds', '--depends-on', 'E01', '--groups', g);
  assert.equal(made.code, 0, made.err);
  assert.match(made.out, /created docs\/delivery\/epics\/E02-returns-and-refunds\/EPIC\.md  \(E02, tasks RET-01/);
  const epic = p.read('docs/delivery/epics/E02-returns-and-refunds/EPIC.md');
  assert.match(epic, /^---\nid: E02\ntitle: Returns and refunds\nprefix: RET\ncriteria_groups: \["\d+"\]\nmodules: \[\]\ndepends_on: \[E01\]\ndiscussed: null +#/);
  assert.match(epic, /^# E02 · Returns and refunds$/m);

  assert.match(p.run('epic', 'add', 'Returns again').err, /prefix RET is taken/);
  assert.match(p.run('epic', 'add', 'Returns again', '--prefix', 'ORD').err, /--prefix ORD is taken/);
  assert.match(p.run('epic', 'add', 'Stock', '--prefix', 'STK', '--groups', g).err, new RegExp(`group ${g} already belongs to E02`));
  assert.match(p.run('epic', 'add', 'Stock', '--prefix', 'STK', '--depends-on', 'E09').err, /unknown epic E09/);
  assert.equal(p.run('epic', 'add').code, 1);
  assert.equal(JSON.parse(p.run('epic', 'add', 'Stock', '--prefix', 'STK', '--json').out).added.id, 'E03');
  assert.equal(p.run('check').code, 0);

  assert.equal(p.run('add', 'E02', 'Accept a return').code, 0);
  assert.equal(p.run('brief', 'E02').code, 0);
  const brief = p.read('.botsman/work/E02/brief.md');
  assert.match(brief, /## Tasks this epic already has[\s\S]*never renumber[\s\S]*\*\*RET-01\*\* Accept a return/);
  assert.match(brief, /## Criteria no task traces yet\n\n- \*\*\d+\.1\*\* A customer returns an order within 14 days/);
  p.done();
});

test('init --agent codex installs the skill, TOML roles, the hook and AGENTS.md; both keeps the two apart; uninstall removes them', () => {
  const p = new Project(['--name', 'Shop', '--agent', 'codex']);
  for (const f of ['.claude', 'CLAUDE.md']) assert.equal(p.has(f), false, f);
  const skill = p.read('.agents/skills/botsman/SKILL.md');
  assert.match(skill, /^---\nname: botsman\ndescription: /);
  assert.match(skill, /`\$botsman next \[area\]`/);
  assert.match(skill, /Read `AGENTS\.md`/);
  const all = ['.agents/skills/botsman/SKILL.md', '.agents/skills/botsman/references/build.md', '.agents/skills/botsman/references/intake.md', '.agents/skills/botsman/references/regatta.md', '.codex/agents/botsman-planner.toml', '.codex/agents/botsman-candidate.toml', '.codex/agents/botsman-evaluator.toml', 'AGENTS.md', 'docs/delivery/README.md', 'docs/delivery/_templates/epic.md'].map(f => p.read(f)).join('\n').replace('<!-- /botsman -->', '');
  assert.doesNotMatch(all, /\.claude|CLAUDE\.md|Claude Code|[ `(]\/botsman /);
  assert.match(p.read('.agents/skills/botsman/references/build.md'), /\.codex\/agents\/botsman-implementer\.toml/);
  for (const m of p.read('.agents/skills/botsman/references/orchestration.md').matchAll(/\]\(([^)#]*agents\/botsman-[^)#]+)/g)) assert.ok(p.has(join('.agents/skills/botsman/references', m[1])), m[1]);
  assert.match(p.read('.agents/skills/botsman/references/regatta.md'), /^# \$botsman regatta <TASK>[\s\S]*\.codex\/agents\/botsman-candidate\.toml/);
  const role = p.read('.codex/agents/botsman-reviewer.toml');
  assert.match(role, /^name = "botsman-reviewer"\ndescription = "Reviews one task's branch[^\n]*"\ndeveloper_instructions = '''\nYou review/m);
  assert.match(role, /\n'''\n$/);
  const hooks = JSON.parse(p.read('.codex/hooks.json'));
  assert.match(hooks.hooks.SessionStart[0].hooks[0].command, /git rev-parse --show-toplevel\)\/tools\/botsman\/botsman\.mts" session-start$/);
  assert.match(p.read('AGENTS.md'), /<!-- botsman -->[\s\S]*`\$botsman next`[\s\S]*<!-- \/botsman -->\n$/);
  assert.match(p.run('intake').out, /\$botsman intake/);
  assert.match(JSON.parse(p.run('intake', '--json').out).next, /\/botsman intake/);
  assert.equal(p.run('check').code, 0);

  // an update without --agent keeps to what is installed
  assert.equal(p.source('init', '--update').code, 0);
  assert.equal(p.has('.claude'), false);
  // adding Claude Code next to it
  assert.equal(p.source('init', '--agent', 'both').code, 0);
  assert.match(p.read('.claude/skills/botsman/SKILL.md'), /`\/botsman next \[area\]`/);
  for (const f of ['.claude/skills/botsman/references/regatta.md', '.claude/agents/botsman-candidate.md', '.claude/agents/botsman-evaluator.md']) assert.ok(p.has(f), f);
  assert.ok(p.has('.claude/agents/botsman-reviewer.md'));
  assert.match(p.read('CLAUDE.md'), /<!-- botsman -->/);
  assert.match(p.run('intake').out, /[^$]\/botsman intake/);

  const gone = p.run('uninstall', '--yes');
  assert.equal(gone.code, 0, gone.err);
  for (const f of ['.agents/skills/botsman', '.codex/agents/botsman-reviewer.toml', '.claude/skills/botsman', '.claude/agents/botsman-reviewer.md', 'tools/botsman']) assert.equal(p.has(f), false, f);
  assert.doesNotMatch(p.read('AGENTS.md') + p.read('CLAUDE.md'), /botsman/);
  assert.doesNotMatch(p.read('.codex/hooks.json'), /botsman/);
  assert.match(p.source('init', '--agent', 'cursor').err, /--agent must be claude, codex or both/);
  p.done();
});

test('no dead ends: every refusal says what is missing and what to run', () => {
  const p = new Project(['--name', 'Shop']);
  const now = () => p.run('next').out.split('What to do now:')[1] ?? '';
  const epicFile = 'docs/delivery/epics/E01-orders/EPIC.md';

  // an empty project
  for (const a of [['gate', 'breakdown', 'E01'], ['gate', 'breakdown'], ['gate', 'take', 'ORD-01'], ['epic', 'E01'], ['brief', 'E01'], ['show', 'ORD-01']]) {
    const r = p.run(...a);
    assert.equal(r.code, 1, a.join(' '));
    assert.match(r.out + r.err, /there are no (epics|tasks) yet\. Nothing is written down about what to build: \/botsman intake/, a.join(' '));
    assert.doesNotMatch(r.out + r.err, /undefined/);
  }
  assert.match(p.run('epic').out, /^No epics yet\. Nothing is written down/);
  assert.match(now(), /→ Nothing is written down about what to build: \/botsman intake/);
  assert.match(p.run('add', 'Fix it').err, /There are no epics yet[^\n]*epic add "Backlog"/);
  assert.match(p.run('gate', 'nope', 'E01').out, /unknown gate "nope"/);

  // an epic nobody filled in, then one that is not discussed, then one without tasks
  assert.equal(p.run('epic', 'add', 'Orders').code, 0);
  assert.match(now(), /E01 is not filled in \(Goal, Scope, Exit criteria\): write it in docs\/delivery\/epics\/E01-orders\/EPIC\.md, then \/botsman discuss E01/);
  assert.match(p.run('session-start').out, /What to do now: E01 is not filled in/);
  const blank = p.run('gate', 'breakdown', 'E01');
  assert.equal(blank.code, 1);
  assert.match(blank.out, /✖ not filled in: Goal, Scope, Exit criteria[\s\S]*⚠ no requirement criteria[\s\S]*✖ not discussed/);
  assert.match(p.run('gate', 'breakdown', 'E07').out, /unknown epic E07\. The epics are E01/);
  assert.match(p.run('show', 'E01').err, /E01 is an epic/);
  p.write(epicFile, EPIC.replace('discussed: 2026-01-10', 'discussed: null'));
  assert.match(now(), /not discussed: E01\. Start with \/botsman discuss E01/);
  p.write(epicFile, EPIC);
  assert.match(now(), /Discussed but with no tasks yet: E01\. Split it with \/botsman breakdown E01/);
  assert.match(p.run('gate', 'breakdown', 'E01').out, /gate breakdown E01: PASS/);
  assert.match(p.run('show', 'ORD-01').err, /no tasks yet\. Discussed but/);
  p.done();
});

test('next says what holds the work when nothing is ready', () => {
  const p = shop();
  const now = (...a: string[]) => p.run('next', ...a).out.split('What to do now:')[1] ?? '';
  assert.equal(now(), '');
  assert.deepEqual(JSON.parse(p.run('next', '--json').out).way_on, []);
  assert.match(now('frontend'), /No task has the area frontend\.\n[^\n]*1 task\(s\) are ready in other areas \(backend\): \/botsman next/);
  assert.match(now('nowhere'), /"nowhere" is not an area of this project/);

  const first = 'docs/delivery/epics/E01-orders/ORD-01-place-order.md', second = 'docs/delivery/epics/E01-orders/ORD-02-cancel-order.md';
  const todo = p.read(first);
  p.write('docs/decisions/engineering/ADR-002-queue.md', DECISION.replace(/ADR-001/g, 'ADR-002').replace('status: decided', 'status: open'));
  p.write(first, todo.replace('owner: null', 'owner: null\nwaits_on: [ADR-002]'));
  assert.match(now(), /ADR-002 is not decided and holds 2 task\(s\): \/botsman decide ADR-002/);
  assert.match(JSON.parse(p.run('next', '--json').out).way_on[0], /ADR-002 is not decided/);

  p.write(first, todo.replace('owner: null', 'owner: null\nblocked_by: [ORD-02]'));
  assert.match(now(), /Every open task waits on another one/);

  p.write(first, todo);
  p.git('branch', 'task/ORD-01-place-order');
  assert.match(now(), /Already started: ORD-01\./);
  p.git('branch', '-D', 'task/ORD-01-place-order');

  for (const f of [first, second]) p.write(f, p.read(f).replace('status: todo', 'status: done'));
  assert.match(now(), /the epic is not verified: E01\. Run \/botsman verify E01/);
  p.write('docs/delivery/epics/E01-orders/EPIC.md', EPIC.replace('verified: null', 'verified: 2026-02-01'));
  assert.match(now(), /Nothing is left to do in this plan\. New work: \/botsman add/);
  p.done();
});
