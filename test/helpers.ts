// What the test files share: a temporary project with botsman in it, and a small plan.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, cpSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SOURCE = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'botsman.mts');
// No test may start a real coding agent, so the script looks for them in a folder that is not there.
export const ENV = { ...process.env, BOTSMAN_NO_GH: '1', BOTSMAN_AGENTS_PATH: '/nowhere', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' };
delete (ENV as any).LINEAR_API_KEY;
delete (ENV as any).GITHUB_ACTIONS;

// Folders of the tests, gone when the test file is done.
const made: string[] = [];
export const temp = (name: string) => { const d = mkdtempSync(join(tmpdir(), `botsman-${name}-`)); made.push(d); return d; };
process.on('exit', () => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* the system clears it */ } });

export interface Result { code: number; out: string; err: string }

export class Project {
  dir = temp('test');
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
  /** The script in the botsman repository (only `init` needs it). */
  source(...a: string[]) { return this.exec(SOURCE, a); }
  /** The copy `init` put into the project. */
  run(...a: string[]) { return this.exec(join(this.dir, 'tools', 'botsman', 'botsman.mts'), a); }
  write(path: string, text: string) { const f = join(this.dir, path); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); }
  read(path: string) { return readFileSync(join(this.dir, path), 'utf8'); }
  has(path: string) { return existsSync(join(this.dir, path)); }
  config(change: (c: any) => void) { const c = JSON.parse(this.read('.botsman/config.json')); change(c); this.write('.botsman/config.json', JSON.stringify(c, null, 2)); }
  commit(msg: string) { this.git('add', '-A'); this.git('commit', '-q', '-m', msg); }
  /** The same project in another folder, with its worktrees. */
  copy(): Project {
    const q: Project = Object.create(Project.prototype);
    q.dir = temp('test');
    cpSync(this.dir, q.dir, { recursive: true, verbatimSymlinks: true });
    const links = join(q.dir, '.git', 'worktrees');   // git keeps absolute paths between a repository and its worktrees
    const move = (f: string) => { const t = readFileSync(f, 'utf8').split(basename(this.dir)).join(basename(q.dir)); writeFileSync(f, t); return t.trim(); };
    if (existsSync(links)) for (const n of readdirSync(links)) move(move(join(links, n, 'gitdir')));
    return q;
  }
  done() { rmSync(this.dir, { recursive: true, force: true }); }
}

export const EPIC = `---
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

export const DECISION = `---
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

export const task = (id: string, title: string, extra: string, ac: string, applied = '- **ADR-001** One transaction per order.') => `---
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

export const AC1 = '- [ ] **AC1** · 1.1 · unit — A valid order is saved with its lines.\n- [ ] **AC2** · ADR-001/C1 · unit — A failed line → nothing is saved.';

export const PLAN = `---
task: ORD-01
files: [src/orders.ts]
---

# Plan · ORD-01

### Step 1 · AC1, AC2 · Save the order

## Ledger
`;

/** A project with one epic, one decided decision, a criteria file, an architecture doc and two chained tasks. */
export function shop(): Project {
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
