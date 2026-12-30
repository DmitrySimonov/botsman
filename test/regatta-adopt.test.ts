// Adopting a candidate, also when the process dies in the middle; resume, cancel, clean and uninstall.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { race, manifest, edit, tree, inTree, good, ok, no, commits, candidate, evaluate, fine, decided, ADOPT, PLAN_FILE, RUN1 } from './regatta-helpers.ts';
import type { Project } from './helpers.ts';

const subjects = (p: Project) => p.git('log', '--format=%s', `${manifest(p).baseline}..HEAD`).trim().split('\n').filter(Boolean);
const TWO = ['ORD-01 step 3: c02', 'ORD-01 step 2: c02'];
/** The state after a finished adoption, however it got there: both commits once, the ledger entry once, nothing left over. */
function adopted(p: Project, sha: string, log = TWO) {
  assert.deepEqual(subjects(p), log);
  assert.equal(p.git('diff', '--name-only', 'HEAD', sha).trim(), manifest(p).baseline === p.git('merge-base', 'HEAD', sha).trim() && log.length > 2 ? PLAN_FILE : '');
  assert.equal(p.read(PLAN_FILE).match(/regatta r1 · adopted C02/g)?.length, 1);
  assert.equal(p.read(PLAN_FILE).match(/\*\*R\d+\*\* · architectural · [\d-]+ · Totals live in their own module/g)?.length, 1);
  assert.equal(p.git('status', '--porcelain').trim(), `M ${PLAN_FILE}`);
  const m = manifest(p);
  assert.deepEqual([m.status, m.adoption.phase, m.candidates[1].status, m.candidates[0].status], ['adopted', 'recorded', 'adopted', 'passed']);
  assert.equal(existsSync(tree(p, 'adopt')), false);
  assert.equal(p.git('for-each-ref', 'refs/heads/regatta/ORD-01/r1/adopt'), '');
  const again = ok(p, ...ADOPT);
  assert.match(again, /C02 is already adopted as [0-9a-f]{9}\. Nothing to do/);
  assert.deepEqual(subjects(p), log);
}
/** Shell: walks up from $at to the script and collects the processes in $chain. Node 24 on Linux is called MainThread. It
 *  gives up at the top, so that a name nobody thought of fails the test and does not hang it. */
const UP_TO_NODE = `while :; do
  [ "\${at:-0}" -gt 1 ] || { echo 'no node process above this one' >&2; exit 1; }
  chain="$chain $at"
  case "$(ps -o comm= -p $at)" in *node*|MainThread) break;; esac
  at=$(ps -o ppid= -p $at | tr -d ' ')
done`;
/** A git hook that kills git and the script around it, once. */
function bomb(p: Project, hook: string) {
  p.write('.botsman/work/armed', '');
  p.write(`.git/hooks/${hook}`, `#!/bin/sh
[ -f '${p.dir}/.botsman/work/armed' ] || exit 0
rm '${p.dir}/.botsman/work/armed'
chain=""; at=$PPID
${UP_TO_NODE}
kill -9 $chain
`);
  p.git('config', 'core.hooksPath', join(p.dir, '.git/hooks'));
  chmodSync(join(p.dir, '.git/hooks', hook), 0o755);
}

test('adopt puts the chosen commits on the task branch once, records the choice and leads into the normal review', () => {
  const { p, c02 } = decided();
  p.run('ledger', 'ORD-01', '--add', 'a note');   // not committed: the ledger may be ahead of the baseline
  const out = ok(p, ...ADOPT);
  assert.match(out, /C02 is on task\/ORD-01-place: 2 commit\(s\)[\s\S]*Next:[\s\S]*evidence under each AC, then .*review-pack ORD-01 and the full review rounds/);
  assert.match(p.read(PLAN_FILE), /regatta r1 · adopted C02 · [0-9a-f]{40} as [0-9a-f]{40} · by Dana · "take C02"/);
  assert.match(no(p, 'adopt', 'ORD-01', 'C01', '--by', 'Dana', '--words', 'no, C01'), /C02 is the adopted candidate of r1/);
  assert.match(no(p, 'cancel', 'ORD-01'), /r1 is adopted/);
  adopted(p, c02);
  // the ordinary gates are as strict as before
  const done = p.run('gate', 'done', 'ORD-01');
  assert.equal(done.code, 1);
  assert.match(done.out, /AC1: verify unit needs evidence/);
  assert.match(done.out, /✖ architectural rulings not promoted to a decision: R1/);
  assert.doesNotMatch(done.out, /regatta/);
  p.run('review-pack', 'ORD-01');
  assert.match(p.read('.botsman/work/ORD-01/review-pack.md'), /src\/double\.mjs/);
  assert.equal(p.git('branch', '-r').trim(), '');
  p.done();
});

test('ledger commits after the baseline are kept, any other change stops the adoption', () => {
  const { p, c02 } = decided();
  p.commit('ORD-01 ledger');
  ok(p, ...ADOPT);
  adopted(p, c02, [...TWO, 'ORD-01 ledger']);
  p.done();

  for (const [change, why] of [
    [(q: Project) => { q.write('src/orders.mjs', 'export const version = 1; // hotfix\n'); q.commit('hotfix'); }, /task\/ORD-01-place changed since the baseline: src\/orders\.mjs/],
    [(q: Project) => { q.write('src/orders.mjs', 'mine\n'); }, /changes that are not committed: src\/orders\.mjs/],
    [(q: Project) => { q.write(PLAN_FILE, q.read(PLAN_FILE).replace('how the total is computed', 'everything')); q.commit('plan'); }, /the plan is not the one the candidates were built from/],
    [(q: Project) => { q.git('reset', '-q', '--hard', 'HEAD~1'); }, /the baseline [0-9a-f]+ is no longer in/],
    [(q: Project) => { q.git('checkout', '-q', '-b', 'other'); }, /this checkout is on other/],
  ] as [(q: Project) => void, RegExp][]) {
    const { p: q } = decided();
    change(q);
    const head = q.git('rev-parse', 'HEAD'), status = q.git('status', '--porcelain');
    assert.match(no(q, ...ADOPT), why);
    assert.deepEqual([q.git('rev-parse', 'HEAD'), q.git('status', '--porcelain'), manifest(q).adoption, manifest(q).candidates[1].status], [head, status, null, 'passed']);
    q.done();
  }
});

test('killed between two cherry-picks: the task branch is untouched, the next run finishes', () => {
  const { p, c02 } = decided();
  const head = p.git('rev-parse', 'HEAD');
  bomb(p, 'post-commit');
  const r = p.run('regatta', ...ADOPT);
  assert.equal(r.code, -1, 'the script was killed');
  assert.equal(existsSync(join(p.dir, '.botsman/work/armed')), false, 'the hook ran');
  assert.deepEqual([p.git('rev-parse', 'HEAD'), manifest(p).adoption.phase], [head, 'preparing']);
  assert.equal(inTree(p, 'adopt', 'rev-list', '--count', `${manifest(p).baseline}..HEAD`), '1', 'one of two commits was picked');
  assert.match(p.run('gate', 'done', 'ORD-01').out, /✖ adopting C02 of regatta r1 is not finished/);
  assert.match(ok(p, 'status', 'ORD-01'), /adopting C02 is not finished \(preparing\)/);
  ok(p, 'adopt', 'ORD-01', 'C02');   // the yes is already recorded
  assert.equal(manifest(p).adoption.by, 'Dana');
  adopted(p, c02);
  p.done();
});

test('killed right after the task branch moved: the next run records it and picks nothing again', () => {
  const { p, c02 } = decided();
  bomb(p, 'post-merge');
  assert.equal(p.run('regatta', ...ADOPT).code, -1);
  assert.deepEqual([manifest(p).adoption.phase, subjects(p).length], ['moving', 2]);
  assert.match(no(p, 'cancel', 'ORD-01'), /C02 is already on task\/ORD-01-place, only the record is missing: finish that first/);
  assert.match(no(p, 'adopt', 'ORD-01', 'C01', '--by', 'Eve', '--words', 'C01'), /C02 is the adopted candidate/);
  ok(p, 'resume', 'ORD-01');
  ok(p, 'adopt', 'ORD-01', 'C02');
  adopted(p, c02);
  p.done();

  // the person went on committing before the second run
  const { p: q } = decided();
  bomb(q, 'post-merge');
  q.run('regatta', ...ADOPT);
  q.write('src/more.mjs', 'x\n'); q.commit('more');
  ok(q, 'adopt', 'ORD-01', 'C02');
  assert.deepEqual(subjects(q), ['more', ...TWO]);
  q.done();
});

test('killed while git writes the files of the task branch: they are recognised, your own changes are not touched', () => {
  const { p, c02 } = decided();
  // git asks this filter for src/orders.mjs; in the task's checkout it kills git and the script
  p.write('.botsman/work/filter.sh', `#!/bin/sh
if [ -f '${p.dir}/.botsman/work/armed' ] && [ "$(pwd -P)" = "$(cd '${p.dir}' && pwd -P)" ]; then
  rm '${p.dir}/.botsman/work/armed'; chain=""; at=$PPID
  ${UP_TO_NODE}
  kill -9 $chain; exit 1
fi
cat
`);
  p.write('.git/info/attributes', 'src/orders.mjs filter=bomb\n');
  p.git('config', 'filter.bomb.smudge', `sh '${p.dir}/.botsman/work/filter.sh'`);
  p.write('.botsman/work/armed', '');
  const head = p.git('rev-parse', 'HEAD');
  assert.equal(p.run('regatta', ...ADOPT).code, -1);
  assert.deepEqual([p.git('rev-parse', 'HEAD'), manifest(p).adoption.phase], [head, 'moving']);
  const lock = join(p.dir, '.git/index.lock');
  assert.ok(existsSync(lock), 'git died holding its lock');
  assert.match(no(p, 'adopt', 'ORD-01', 'C02'), /git left .*index\.lock[\s\S]*run adopt again: it goes on from where it stopped/);
  rmSync(lock);
  assert.match(p.git('status', '--porcelain', '-uall'), /src\//, 'a part of the files is already there');
  ok(p, 'adopt', 'ORD-01', 'C02');
  adopted(p, c02);
  p.done();

  // the same moment, with a file of the person's in the way
  const { p: q, c02: sha } = decided();
  bomb(q, 'post-merge');
  q.run('regatta', ...ADOPT);
  q.git('reset', '-q', '--hard', manifest(q).adoption.from);
  q.write('src/double.mjs', 'my own idea\n');
  assert.match(no(q, 'adopt', 'ORD-01', 'C02'), /these files are in C02 and also have your own changes here, or git ignores them: src\/double\.mjs\. Nothing was overwritten/);
  assert.equal(q.read('src/double.mjs'), 'my own idea\n');
  rmSync(join(q.dir, 'src/double.mjs'));
  ok(q, 'adopt', 'ORD-01', 'C02');
  adopted(q, sha);
  q.done();
});

test('an adoption that was cut off before the branch moved can be cancelled, and ends by itself when the plan changed', () => {
  const cut = () => { const { p } = decided(); bomb(p, 'post-merge'); p.run('regatta', ...ADOPT); const sha = manifest(p).adoption.result; p.git('reset', '-q', '--hard', manifest(p).adoption.from); return { p, sha }; };
  // git had written one file of the result and removed another
  const half = (p: Project, sha: string) => { p.write('src/double.mjs', p.git('show', `${sha}:src/double.mjs`).slice(0, 10)); rmSync(join(p.dir, 'src/orders.mjs')); };
  const { p, sha } = cut();
  half(p, sha);
  assert.match(ok(p, 'cancel', 'ORD-01'), /r1 is cancelled/);
  assert.equal(p.git('status', '--porcelain', '-uall').trim(), `M ${PLAN_FILE}`);
  assert.equal(p.git('for-each-ref', 'refs/heads/regatta/ORD-01/r1/adopt'), '');
  p.done();

  const { p: q, sha: s2 } = cut();
  half(q, s2);
  q.write(PLAN_FILE, q.read(PLAN_FILE).replace('how the total is computed', 'everything'));
  assert.match(no(q, 'adopt', 'ORD-01', 'C02'), /nothing was adopted:[\s\S]*the plan is not the one/);
  assert.equal(q.git('status', '--porcelain', '-uall').trim(), `M ${PLAN_FILE}`);
  assert.deepEqual([manifest(q).adoption, manifest(q).status], [null, 'passed']);
  ok(q, 'cancel', 'ORD-01');
  q.done();
});

test('a cut-off fast-forward is cleaned up when the ledger was committed meanwhile, and when folders and files changed places', () => {
  const { p, c02 } = decided();
  bomb(p, 'post-merge'); p.run('regatta', ...ADOPT);
  const m = manifest(p);
  p.git('reset', '-q', '--hard', m.adoption.from);
  p.write('src/double.mjs', p.git('show', `${m.adoption.result}:src/double.mjs`).slice(0, 10)); rmSync(join(p.dir, 'src/orders.mjs'));
  p.run('ledger', 'ORD-01', '--add', 'a note'); p.git('commit', '-q', '-m', 'ledger', '--', PLAN_FILE);
  ok(p, ...ADOPT);
  adopted(p, c02, [...TWO, 'ledger']);
  p.done();

  // src/util/ becomes a file, src/flat becomes a folder
  const q = race();
  q.write('src/util/a.mjs', 'export const a = 1;\n'); q.write('src/flat', 'flat\n'); q.commit('more files');
  ok(q, 'ORD-01'); ok(q, 'begin', 'ORD-01', 'C02');
  inTree(q, 'c02', 'rm', '-q', '-r', 'src/util', 'src/flat');
  const sha = commits(q, 'c02', { ...good(), 'src/util': 'one file now\n', 'src/flat/b.mjs': 'export const b = 2;\n' });
  ok(q, 'submit', 'ORD-01', 'C02', '--commit', sha); ok(q, 'submit', 'ORD-01', 'C01', '--failed', 'none');
  ok(q, 'verify', 'ORD-01');
  evaluate(q, { candidates: { C02: fine() }, outcome: 'WINNER', recommended: 'C02', why: 'the only one' });
  bomb(q, 'post-merge'); q.run('regatta', ...ADOPT);
  const at = manifest(q).adoption;
  q.git('reset', '-q', '--mixed', at.from);   // every file of the result is there, and the branch did not move
  assert.equal(q.read('src/util'), 'one file now\n');
  q.write('src/flat/mine.txt', 'my own file\n');
  assert.match(no(q, ...ADOPT), /your own changes here, or git ignores them: src\/flat\. Nothing was overwritten/);
  rmSync(join(q.dir, 'src/flat/mine.txt'));
  ok(q, ...ADOPT);
  assert.deepEqual([q.git('log', '-1', '--format=%s').trim(), q.read('src/flat/b.mjs'), q.git('status', '--porcelain').trim()], ['ORD-01 step 2: c02', 'export const b = 2;\n', `M ${PLAN_FILE}`]);
  q.done();
});

test('adopt never overwrites a file git ignores', () => {
  const { p, c02 } = decided();
  p.write('.git/info/exclude', 'src/double.mjs\n');
  p.write('src/double.mjs', 'the only copy of my notes\n');
  assert.match(no(p, ...ADOPT), /files of its own where these are now: src\/double\.mjs\. Nothing was overwritten/);
  assert.equal(p.read('src/double.mjs'), 'the only copy of my notes\n');
  rmSync(join(p.dir, 'src/double.mjs'));
  ok(p, ...ADOPT);
  adopted(p, c02);
  p.done();
});

test('worktrees git did not finish are made again; a copy without its .git file never means the checkout around it', () => {
  const { p, c02 } = decided();
  // what a killed "git worktree add" leaves: locked, and here also without its folder
  const half = (q: Project, name: string, ...a: string[]) => { q.git('worktree', 'add', '-q', '--lock', ...a); if (name) rmSync(tree(q, name), { recursive: true, force: true }); };
  half(p, 'adopt', '--detach', tree(p, 'adopt'), 'HEAD');
  ok(p, ...ADOPT);
  adopted(p, c02);
  p.done();

  const q = race();
  ok(q, 'ORD-01');
  q.git('worktree', 'remove', '--force', tree(q, 'c02')); rmSync(join(q.dir, RUN1, 'ready/c02'));
  half(q, '', tree(q, 'c02'), 'regatta/ORD-01/r1/c02');
  rmSync(join(tree(q, 'c02'), 'src'), { recursive: true });
  ok(q, 'resume', 'ORD-01');
  assert.equal(inTree(q, 'c02', 'status', '--porcelain'), '');
  assert.ok(existsSync(join(tree(q, 'c02'), 'src/orders.mjs')));
  assert.doesNotMatch(q.git('worktree', 'list', '--porcelain'), /locked/);
  q.done();
});

test('commits after a cut-off adoption, picks by hand and unfinished git operations are seen', () => {
  // the ledger was committed between the two runs: the result is built again on top of it
  const { p, c02 } = decided();
  bomb(p, 'post-merge');
  p.run('regatta', ...ADOPT);
  p.git('reset', '-q', '--hard', manifest(p).adoption.from);
  p.run('ledger', 'ORD-01', '--add', 'meanwhile'); p.commit('ORD-01 ledger');
  ok(p, 'adopt', 'ORD-01', 'C02');
  adopted(p, c02, [...TWO, 'ORD-01 ledger']);
  p.done();

  // one of two commits picked by hand, then both
  const { p: q, c02: sha } = decided();
  q.git('commit', '-q', '-am', 'ORD-01 ledger');
  const [first, second] = q.git('rev-list', '--reverse', `${manifest(q).baseline}..${sha}`).trim().split('\n');
  q.git('cherry-pick', first);
  assert.match(no(q, ...ADOPT), /1 of 2 commits of C02 are already on task\/ORD-01-place, picked by hand/);
  q.git('cherry-pick', second);
  ok(q, ...ADOPT);
  adopted(q, sha, [...TWO, 'ORD-01 ledger']);
  q.done();

  const { p: o } = decided();
  o.git('branch', 'side'); o.write('src/orders.mjs', 'a\n'); o.git('commit', '-q', '-m', 'a', 'src/orders.mjs');
  o.git('stash', '-q'); o.git('checkout', '-q', 'side'); o.write('src/orders.mjs', 'b\n'); o.git('commit', '-q', '-m', 'b', 'src/orders.mjs'); o.git('checkout', '-q', 'task/ORD-01-place');
  assert.throws(() => o.git('cherry-pick', 'side'));
  const before = o.git('status', '--porcelain');
  assert.match(no(o, ...ADOPT), /a cherry-pick is not finished in this checkout/);
  assert.equal(o.git('status', '--porcelain'), before);
  o.done();
});

test('the lock of a dead process does not block, the lock of a live one does', () => {
  const { p, c02 } = decided();
  p.write('.botsman/work/ORD-01/regatta/lock', '999999');
  ok(p, ...ADOPT);
  adopted(p, c02);
  p.write('.botsman/work/ORD-01/regatta/lock', String(process.pid));
  assert.match(no(p, 'clean', 'ORD-01'), new RegExp(`another "botsman regatta" command is working on ORD-01 \\(process ${process.pid}\\)`));
  ok(p, 'status', 'ORD-01');
  p.done();
});

test('resume repairs what is missing and leaves finished candidates alone', () => {
  const p = race({ config: c => { c.regatta.setup = 'echo x >> setup-ran'; c.regatta.candidates = 3; } });
  p.write('.gitignore', p.read('.gitignore') + 'setup-ran\n'); p.commit('ignore');
  ok(p, 'ORD-01');
  const sha = candidate(p, 'c01', good());
  ok(p, 'begin', 'ORD-01', 'C02');
  const half = commits(p, 'c02', { 'src/half.mjs': 'x\n' });
  writeFileSync(join(tree(p, 'c02'), 'src/open.mjs'), 'not committed\n');
  p.git('worktree', 'remove', tree(p, 'c03'));
  const before = manifest(p).candidates[0];
  const out = ok(p, 'resume', 'ORD-01');
  assert.match(out, /C01 {2}evaluating[\s\S]*C02 runs until[\s\S]*begin ORD-01 r1\/C02 --again[\s\S]*start C03/);
  assert.deepEqual(manifest(p).candidates[0], before);
  assert.deepEqual([inTree(p, 'c01', 'rev-parse', 'HEAD'), inTree(p, 'c02', 'rev-parse', 'HEAD')], [sha, half]);
  assert.ok(existsSync(join(tree(p, 'c02'), 'src/open.mjs')));
  assert.equal(inTree(p, 'c03', 'rev-parse', 'HEAD'), manifest(p).baseline);
  // a start that was cut off before the candidates existed
  const q = race();
  ok(q, 'ORD-01');
  edit(q, m => { m.status = 'pending'; });
  q.git('worktree', 'remove', tree(q, 'c02')); q.git('branch', '-D', 'regatta/ORD-01/r1/c02');
  assert.match(ok(q, 'status', 'ORD-01'), /the start was cut off: .* resume ORD-01/);
  assert.doesNotMatch(ok(q, 'resume', 'ORD-01'), /checking the baseline/);
  assert.equal(manifest(q).status, 'running');
  assert.equal(q.read(PLAN_FILE).match(/regatta r1 · started/g)?.length, 1);
  assert.ok(existsSync(tree(q, 'c02')));
  p.done(); q.done();
});

test('cancel keeps the results; clean lists first and never removes uncommitted or unsubmitted work; uninstall waits', () => {
  const p = race({ config: c => { c.regatta.candidates = 4; c.regatta.parallel = 4; } });
  ok(p, 'ORD-01');
  const sha = candidate(p, 'c01', good());
  for (const c of ['c02', 'c03']) ok(p, 'begin', 'ORD-01', c);
  writeFileSync(join(tree(p, 'c02'), 'idea.txt'), 'only here');
  commits(p, 'c03', { 'src/half.mjs': 'x\n' });
  assert.match(ok(p, 'clean', 'ORD-01'), /Nothing to clean[\s\S]*kept: r1 is running/);
  assert.match(ok(p, 'cancel', 'ORD-01'), /cancelled[\s\S]*cannot stop agents\. Stop those of C02, C03/);
  assert.match(no(p, 'exec', 'ORD-01', 'C02', '--', 'true'), /C02 is cancelled/);
  assert.match(no(p, 'cancel', 'ORD-01'), /already cancelled/);
  assert.equal(manifest(p).candidates[0].commit, sha);

  const un = p.run('uninstall', '--yes');
  assert.equal(un.code, 1);
  assert.match(un.out, /Not removed: 4 Regatta worktree\(s\) may hold work that exists nowhere else/);
  assert.ok(p.has('tools/botsman/botsman.mts'));

  const listed = ok(p, 'clean', 'ORD-01');
  assert.match(listed, /This would clean up[\s\S]*worktrees\/c01[\s\S]*delete branch regatta\/ORD-01\/r1\/c01[\s\S]*kept: .*c02 has work that is not committed: idea\.txt[\s\S]*kept: C03 of r1 has commits that were never submitted[\s\S]*--yes/);
  assert.ok(existsSync(tree(p, 'c01')));
  ok(p, 'clean', 'ORD-01', '--yes');
  assert.deepEqual(['c01', 'c02', 'c03', 'c04', 'check-base'].map(c => existsSync(tree(p, c))), [false, true, true, false, false]);
  ok(p, 'clean', 'ORD-01', '--yes', '--force');
  assert.deepEqual([existsSync(tree(p, 'c02')), existsSync(tree(p, 'c03'))], [true, false]);
  assert.ok(p.has(`${RUN1}/manifest.json`) && p.has(`${RUN1}/report.md`));
  rmSync(join(tree(p, 'c02'), 'idea.txt'));
  ok(p, 'clean', 'ORD-01', '--yes');
  assert.equal(p.git('for-each-ref', 'refs/heads/regatta/'), '');
  assert.equal(p.run('uninstall', '--yes').code, 0);
  p.done();
});
