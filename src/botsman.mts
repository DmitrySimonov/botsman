#!/usr/bin/env node
// botsman: the deterministic half of the `botsman` skill for Claude Code.
// Reads the delivery and decision folders of a project, builds the task graph, computes states,
// checks the format, enforces the gates, ranks the next tasks, and writes the
// briefs and summaries the skill and its agents read.
// Everything project-specific comes from .botsman/config.json.
// No dependencies: runs with `node <path>/botsman.mts <command>` on Node 22.18+.

import { readFileSync, writeFileSync, readdirSync, existsSync, statSync, lstatSync, readlinkSync, realpathSync, accessSync, constants, mkdirSync, mkdtempSync, chmodSync, appendFileSync, renameSync, rmSync, rmdirSync, cpSync, utimesSync } from 'node:fs';
import { join, basename, relative, resolve, dirname, isAbsolute, delimiter, sep, posix } from 'node:path';
import { tmpdir, userInfo } from 'node:os';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { connect } from 'node:net';

const [cmd, ...argv] = process.argv.slice(2);
// `regatta exec <TASK> <C> -- <command>`: what follows `--` belongs to that command, not to this script.
const DASHES = cmd === 'regatta' ? argv.indexOf('--') : -1;
const args = DASHES < 0 ? argv : argv.slice(0, DASHES);
const PASSTHROUGH = DASHES < 0 ? [] : argv.slice(DASHES + 1);
const VALUE_FLAGS = /^--(since|for|add|ruling|promote|to|staging|name|base|kind|area|size|touches|blocked-by|port|agent|prefix|depends-on|groups|modules|by|words|candidates|focus|commit|report|file|model|usage|failed|with|pick|trouble|problem)$/;
const positional = args.filter((a, i) => !a.startsWith('-') && !(i > 0 && VALUE_FLAGS.test(args[i - 1])));
const optVal = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
// The version of the file formats and of the --json output. A project's config names the one it was written for.
const FORMAT = 1;
const VERSION = '0.3.0';   // the release of this script; test/ checks it against package.json
const JSON_OUT = args.includes('--json');
const emit = (command: string, data: object) => console.log(JSON.stringify({ schema: FORMAT, command, ...data }, null, 2));

// ---------- paths ----------

const SCRIPT = fileURLToPath(import.meta.url);

// The project root is the nearest folder, from the working directory up, that holds .botsman/config.json.
// A script copied into a project (tools/botsman/botsman.mts) also finds the project it lives in.
function findRoot(starts: string[]): string | null {
  for (const start of starts) {
    let dir = start;
    for (;;) {
      if (existsSync(join(dir, '.botsman', 'config.json'))) return dir;
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  return null;
}
const NO_PROJECT = !cmd || ['help', '--help', '-h', 'version', '--version', '-v'].includes(cmd);
const NEAREST = cmd === 'init' ? process.cwd() : findRoot([process.cwd(), join(dirname(SCRIPT), '..', '..')]);
// A Regatta candidate works in a worktree inside .botsman/work/ of the task's checkout, and that worktree has a config of
// its own. The run belongs to the checkout around it, so `regatta` commands look there.
const FOUND = cmd === 'regatta' && NEAREST ? NEAREST.split(join(sep, '.botsman', 'work', sep))[0] : NEAREST;
if (!FOUND && !NO_PROJECT) {
  console.error('No .botsman/config.json here or in any folder above. Run `botsman init` in the project first.');
  process.exit(1);
}
const ROOT = FOUND ?? process.cwd();
const DOT = join(ROOT, '.botsman');
const CONFIG_FILE = join(DOT, 'config.json');
const WORK_DIR = join(DOT, 'work');           // local: briefs and review packs
const STAGING_DIR = join(DOT, 'staging');     // local: parallel breakdown output before it is applied

// ---------- config (.botsman/config.json; a missing key means the default) ----------

interface DecisionKind { ids: string[]; answered_by?: string }
// Something the checks of one candidate could share with another: a database, a cache, a port, an outside sandbox.
interface Resource { name: string; env?: Record<string, string>; up?: string; down?: string; exclusive?: boolean }

const DEFAULT_CONFIG = {
  version: FORMAT,             // the format this project's files follow; a newer one than the script knows is refused
  project: { name: '' },
  paths: {
    delivery: 'docs/delivery',                       // epics/, questions/, _templates/, README.md
    decisions: 'docs/decisions',                     // one subfolder per decision kind
    architecture: 'docs/architecture',               // the documents that task `refs` cite
    criteria: 'docs/delivery/sources/criteria.tsv',  // requirement criteria, optional
    requirements: 'docs/delivery/sources/requirements.md',  // the document /botsman intake writes, optional
  },
  git: { base: 'main', remote: 'origin', branch_prefix: 'task/' },
  ids: {
    task: '[A-Z]+-\\d+',      // regex source of a task ID
    question_prefix: 'Q',     // Q-001
    decision_epic: '',        // the epic that holds decision and spike tasks, if the project has one
    backlog_epic: '',         // the epic that holds one-off tasks (bugs, chores) added with `botsman add`; it needs no discussion
  },
  decisions: {
    // folder name under paths.decisions → the ID patterns of that kind (regex sources, no capturing groups)
    kinds: { engineering: { ids: ['ADR-\\d+'] } } as Record<string, DecisionKind>,
    new_prefix: 'ADR',        // prefix of a decision created during the work: ADR-001
  },
  requirements: {
    name: 'requirements',           // how the requirements document is called in output: "PRD", "spec"
    criterion_id: '\\d+\\.\\d+',    // regex source of a criterion ID in the criteria file and in AC traces
    traces: [] as string[],         // more AC trace forms the project accepts (regex sources)
  },
  refs: { file: '\\d\\d', section_mark: '§' },   // a task ref "01 §4 Title": file prefix, mark, section number
  modules: [] as string[],          // when not empty, `touches`, epic `modules` and decision `scope` must use these names
  scope: { broad: [] as string[] },
  vocab: {
    kinds: ['decision', 'spike', 'code', 'infra', 'test', 'ops', 'design'],
    areas: ['backend', 'frontend', 'infra', 'data', 'qa', 'product'],
    artifact_kinds: ['contract', 'endpoint', 'table', 'event', 'job', 'config', 'lib', 'component', 'page', 'fixture', 'infra', 'doc'],
    vague: [
      '\\bcorrectly\\b', '\\bproperly\\b', '\\bappropriate(ly)?\\b', '\\buser[- ]friendly\\b',
      '\\bfast\\b', '\\bquickly\\b', '\\betc\\.?', '\\bas needed\\b', '\\bshould work\\b',
      '\\bworks?\\s+as expected\\b', '\\bseamless(ly)?\\b', '\\brobust\\b',
    ],
  },
  language: { title: 'Product language', forbidden: [] as string[], preferred: [] as string[] },
  gates: { discuss: true, plan: true, evidence: true, decision_coverage: true, rulings: true, epic_verification: true },
  plan_kinds: ['code', 'infra', 'test', 'ops'],
  breakdown: { parallel: 3 },
  build: { review_rounds: 3, fix_attempts: 2, min_reviews: 2, mode: 'pod' },   // mode: pod (an implementer agent) or inline (the main session implements)
  // The short lane: a task with `size: small` skips the plan and needs fewer review rounds.
  small: { plan: false, min_reviews: 1, max_ac: 3 },
  claims: { stale_days: 7 },   // a claim with no commit and no PR activity for this many days is idle
  models: {
    orchestrator: 'inherit', planner: 'inherit', specialist: 'inherit', implementer: 'inherit',
    reviewer: 'inherit', second_reviewer: 'inherit', verifier: 'inherit', fallback: '', effort: '',
  },
  verify: { test_command: '', timeout_s: 600 },   // how to run one test file again, with {file}: "npm test -- {file}"
  // Several candidates for one task, compared by the same checks (`botsman regatta`). Off for every task that does not ask for it.
  regatta: {
    enabled: true,
    candidates: 3, parallel: 2, max_candidates: 5,
    timeout_s: 1800,                          // for one candidate
    ideas_timeout_s: 1200,                    // for one agent of `regatta ideas`
    setup: '',                                // run in every fresh worktree: "npm ci"
    checks: {} as Record<string, string>,     // name → command: build, lint, typecheck
    check_timeout_s: 600,                     // for one command
    samples: 5,                               // runs of the metric per candidate at most; three when they settle it
    protected: [] as string[],                // files a candidate must not change: lint and test settings, benchmark data
    resources: null as Resource[] | null,     // what the checks share; [] says "nothing"; a run refuses to start while it is null
    env: {} as Record<string, string>,        // fixed variables for the checks
    pass_env: [] as string[],                 // names of variables the checks may read from your shell; nothing else gets through
    port_base: 41000,
    agents: [] as string[],                   // who may get the project's code when the script starts the agents; empty: the ones botsman is set up for
    programs: {} as Record<string, OwnProgram>,   // more agents, described by how to start them
    agents_read: [] as string[],              // more files and folders these agents may read, besides their own copy, installed packages and the usual tools
  },
  github: { issues: false, label: 'botsman', epic_prefix: 'epic:', state_prefix: 'state:' },   // the GitHub Issues mirror
  session_start: { enabled: true, github: false },
  standup: { since: '24h' },
  linear: {
    team: '',
    repo_url: '',
    label: 'botsman',
    states: { waiting: 'Backlog', ready: 'Todo', progress: 'In Progress', review: 'In Review', done: 'Done', dropped: 'Canceled' },
    users: {} as Record<string, string>,
  },
};
type Config = typeof DEFAULT_CONFIG;

function deepMerge(a: any, b: any): any {
  if (b === undefined) return a;
  const obj = (x: any) => x && typeof x === 'object' && !Array.isArray(x);
  if (obj(a) && obj(b)) { const o: any = { ...a }; for (const k of Object.keys(b)) o[k] = deepMerge(a[k], b[k]); return o; }
  return b;
}
const stripJsonComments = (text: string) => text.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
function loadConfig(): Config {
  if (!existsSync(CONFIG_FILE)) return DEFAULT_CONFIG;
  try {
    const own = JSON.parse(stripJsonComments(readFileSync(CONFIG_FILE, 'utf8')));
    const cfg: Config = deepMerge(DEFAULT_CONFIG, own);
    // The project's decision kinds replace the default one instead of adding to it.
    if (own.decisions?.kinds) cfg.decisions = { ...cfg.decisions, kinds: own.decisions.kinds };
    return cfg;
  } catch (e: any) {
    console.error(`.botsman/config.json: ${e.message}. Using the defaults.`);
    return DEFAULT_CONFIG;
  }
}
const CFG = loadConfig();
if (cmd !== 'init' && !NO_PROJECT && Number(CFG.version) > FORMAT) {
  console.error(`.botsman/config.json says format version ${CFG.version}, and this script knows up to ${FORMAT}. Update the script: npx botsman@latest init --update`);
  process.exit(1);
}

const cleanPath = (p: string) => p.replace(/^\.\//, '').replace(/\/+$/, '');
const DELIVERY_REL = cleanPath(CFG.paths.delivery);
const DECISIONS_REL = cleanPath(CFG.paths.decisions);
const DELIVERY = join(ROOT, DELIVERY_REL);
const EPICS_DIR = join(DELIVERY, 'epics');
const QUESTIONS_DIR = join(DELIVERY, 'questions');
const DECISIONS_DIR = join(ROOT, DECISIONS_REL);
const ARCH_DIR = join(ROOT, CFG.paths.architecture);
const CRITERIA_FILE = join(ROOT, CFG.paths.criteria);
const REQUIREMENTS_FILE = join(ROOT, CFG.paths.requirements);
const OVERVIEW_FILE = join(ARCH_DIR, 'overview.md');
// How to call this script from the project root, for the messages it prints.
const SELF = relative(ROOT, SCRIPT).startsWith('..') ? SCRIPT : relative(ROOT, SCRIPT);
const RUN = `node ${SELF}`;

// ---------- vocabularies ----------

const KINDS = CFG.vocab.kinds;
const AREAS = CFG.vocab.areas;
const TASK_STATUS = ['todo', 'done', 'dropped'];
const SIZES = ['small', 'standard'];
const DECISION_STATUS = ['open', 'proposed', 'decided', 'superseded', 'rejected'];
const QUESTION_STATUS = ['open', 'answered', 'promoted'];
const VERIFY = ['unit', 'integration', 'e2e', 'contract', 'manual', 'review', 'doc'];
// Which evidence proves which verify method.
const EVIDENCE_FOR: Record<string, string[]> = {
  unit: ['test', 'ci'], integration: ['test', 'ci'], e2e: ['test', 'ci'], contract: ['test', 'ci'],
  manual: ['manual'], review: ['review'], doc: ['doc'],
};
const ARTIFACT_KINDS = CFG.vocab.artifact_kinds;
const NEGATIVE = /\b(refus\w*|reject\w*|denied|cannot|never|not|no|nothing|neither|none|fails?|throws?|ignored|unchanged|rolls? back)\b/i;

// ---------- tiny YAML frontmatter parser ----------
// Supports: `key: scalar`, `key: [a, b]`, `key: null`, quoted strings,
// block lists (`key:` then `  - item`), and `# comments`.

type FM = Record<string, any>;

function stripComment(s: string): string {
  let q: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i);
  }
  return s;
}

function scalar(raw: string): any {
  const s = raw.trim();
  if (s === '' || s === 'null' || s === '~') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    const out: string[] = [];
    let cur = '', q: string | null = null;
    for (const c of inner) {
      if (q) { if (c === q) q = null; else cur += c; continue; }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === ',') { out.push(cur.trim()); cur = ''; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  return s;
}

function parseDoc(text: string): { fm: FM; body: string } {
  if (!text.startsWith('---\n')) return { fm: {}, body: text };
  const end = text.indexOf('\n---', 4);
  if (end < 0) throw new Error('unterminated frontmatter');
  const head = text.slice(4, end);
  const body = text.slice(text.indexOf('\n', end + 1) + 1);
  const fm: FM = {};
  let listKey: string | null = null;
  for (const rawLine of head.split('\n')) {
    const line = stripComment(rawLine).replace(/\s+$/, '');
    if (!line.trim()) continue;
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && listKey) { fm[listKey].push(scalar(item[1])); continue; }
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) throw new Error(`cannot parse frontmatter line: ${rawLine}`);
    if (kv[2] === '') { fm[kv[1]] = []; listKey = kv[1]; } else { fm[kv[1]] = scalar(kv[2]); listKey = null; }
  }
  return { fm, body };
}

const list = (v: any): string[] => (v == null ? [] : Array.isArray(v) ? v.map(String) : [String(v)]);
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const today = () => new Date().toISOString().slice(0, 10);
const nowStamp = () => new Date().toISOString().slice(0, 16).replace('T', ' ');

// ---------- patterns built from the config ----------

function configRe(what: string, source: string, flags = ''): RegExp {
  try { return new RegExp(source, flags); } catch (e: any) {
    console.error(`.botsman/config.json: ${what} is not a valid pattern (${e.message}).`);
    process.exit(1);
  }
}
const TASK_ID = CFG.ids.task;
const BRANCH = CFG.git.branch_prefix;
const Q_PREFIX = CFG.ids.question_prefix;
const NEW_DEC = CFG.decisions.new_prefix;
const REQ = CFG.requirements.name;
const LABEL = CFG.linear.label;
const DEC_PATTERNS = Object.values(CFG.decisions.kinds).flatMap(k => k.ids ?? []);
// One alternation that matches any decision ID of the project (nothing, when no kind is configured).
const DEC_SRC = DEC_PATTERNS.length ? DEC_PATTERNS.map(s => `(?:${s})`).join('|') : '(?!)';
const DECISION_RE = configRe('decisions.kinds', `^(?:${DEC_SRC})$`);
const DEC_TRACE_RE = new RegExp(`^(${DEC_SRC})(?:/(C\\d+))?$`);
const TASK_RE = configRe('ids.task', `^(?:${TASK_ID})$`);
const TASK_FILE_RE = new RegExp(`^(${TASK_ID})-`);
const BRANCH_RE = new RegExp(`^${escRe(BRANCH)}(${TASK_ID})`);
const CRITERION_RE = configRe('requirements.criterion_id', `^(?:${CFG.requirements.criterion_id})$`);
const EXTRA_TRACES = CFG.requirements.traces.map((s, i) => configRe(`requirements.traces[${i}]`, `^(?:${s})$`));
const VAGUE = CFG.vocab.vague.map((s, i) => configRe(`vocab.vague[${i}]`, s, 'i'));
const REF_RE = configRe('refs', `^(${CFG.refs.file})(?:\\s+${escRe(CFG.refs.section_mark)}\\s*([\\d.]+)(?:[–-][\\d.]+)?)?(?:\\s+(.+))?$`);
const isDecisionId = (s: string) => DECISION_RE.test(s);
// The decision kind (folder) a newly created decision goes to.
const NEW_DEC_KIND = Object.entries(CFG.decisions.kinds).find(([, k]) => (k.ids ?? []).some(p => new RegExp(`^(?:${p})$`).test(`${NEW_DEC}-001`)))?.[0] ?? Object.keys(CFG.decisions.kinds)[0] ?? '';
const answeredBy = (kind: string | undefined) => (kind ? CFG.decisions.kinds[kind]?.answered_by : undefined);

// The text of a `## Title` section (up to the next `## `), or null.
function section(body: string, title: string): string | null {
  const lines = body.split('\n');
  const re = new RegExp(`^##\\s+${escRe(title)}\\b`, 'i');
  const i = lines.findIndex(l => re.test(l));
  if (i < 0) return null;
  let j = i + 1;
  while (j < lines.length && !/^##\s/.test(lines[j])) j++;
  return lines.slice(i + 1, j).join('\n').trim();
}

// ---------- staging overlay ----------
// Parallel breakdown agents write into .botsman/staging/<KEY>/ using the repo's own paths.
// With --staging, those files are read on top of the real ones (a staged file wins).

let STAGES: string[] = [];

function stageKeys(): string[] {
  if (!existsSync(STAGING_DIR)) return [];
  return readdirSync(STAGING_DIR).filter(n => !n.startsWith('.') && statSync(join(STAGING_DIR, n)).isDirectory()).sort();
}
function overlay(dir: string): string[] { return [dir, ...STAGES.map(s => join(STAGING_DIR, s, relative(ROOT, dir)))]; }
function mdFiles(dir: string): string[] {
  const byName = new Map<string, string>();
  for (const d of overlay(dir)) {
    if (!existsSync(d)) continue;
    for (const n of readdirSync(d)) if (n.endsWith('.md') && statSync(join(d, n)).isFile()) byName.set(n, join(d, n));
  }
  return [...byName.keys()].sort().map(n => byName.get(n)!);
}
function subdirs(dir: string): string[] {
  const s = new Set<string>();
  for (const d of overlay(dir)) {
    if (!existsSync(d)) continue;
    for (const n of readdirSync(d)) if (statSync(join(d, n)).isDirectory()) s.add(n);
  }
  return [...s].sort();
}

// ---------- model ----------

interface AC { n: number; done: boolean; trace: string[]; verify: string[]; text: string; struck: boolean; line: number; evidence: string[] }
interface Task {
  id: string; title: string; epic: string; kind: string; area: string; size: string; status: string; owner: string | null;
  blockedBy: { id: string; contract: boolean }[]; waitsOn: string[]; placeholders: string[]; questions: string[];
  decisions: string[]; settles: string[]; related: string[]; touches: string[]; criteria: string[]; refs: string[];
  produces: string[]; consumes: string[];
  contract: string | null; decisionsSynced: string | null;
  ac: AC[]; file: string; dir: string; fm: FM; body: string;
}
interface Epic {
  id: string; title: string; prefix: string; dependsOn: string[]; groups: string[]; modules: string[];
  discussed: string | null; verified: string | null; file: string; dir: string; body: string;
}
interface Decision { id: string; title: string; kind: string; status: string; parent: string | null; date: string | null; scope: string[]; supersededBy: string | null; consequences: string[]; file: string }
interface Question { id: string; title: string; status: string; ask: string; blocks: string[]; file: string }
interface Criterion { group: string; part: string; groupTitle: string; id: string; text: string }

interface Problem { level: 'error' | 'warn'; where: string; msg: string }
const problems: Problem[] = [];
const err = (where: string, msg: string) => problems.push({ level: 'error', where, msg });
const warn = (where: string, msg: string) => problems.push({ level: 'warn', where, msg });
const rel = (f: string) => relative(ROOT, f);

function parseAC(body: string, where: string): AC[] {
  const lines = body.split('\n');
  const start = lines.findIndex(l => /^##\s+Acceptance criteria/i.test(l));
  if (start < 0) return [];
  const out: AC[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^##\s/.test(l)) break;
    const m = l.match(/^- \[( |x)\] (~~)?\*\*AC(\d+)\*\*\s*·\s*([^·]+?)\s*·\s*([^—]+?)\s*(?:—\s*(.*))?$/);
    if (!m) {
      if (/^- \[[ x]\]/.test(l)) err(where, `AC line does not match "- [ ] **ACn** · trace · verify — text": ${l.slice(0, 80)}`);
      continue;
    }
    let text = m[6] ?? '';
    const evidence: string[] = [];
    let j = i + 1;
    while (j < lines.length && /^ {2,}\S/.test(lines[j])) {
      const c = lines[j].trim();
      if (c.startsWith('→')) evidence.push(c.slice(1).trim());
      else text += (text ? '\n' : '') + c;
      j++;
    }
    out.push({
      n: Number(m[3]), done: m[1] === 'x', struck: !!m[2], line: i, evidence,
      trace: m[4].split(',').map(s => s.trim()).filter(Boolean),
      verify: m[5].split(/[,|]/).map(s => s.trim()).filter(Boolean),
      text: text.replace(/~~$/, ''),
    });
  }
  return out;
}

const isMetaFile = (f: string) => /^[A-Z][A-Z_-]*\.md$/.test(basename(f)); // EPIC.md, VERIFICATION.md

function loadTasks(): { tasks: Map<string, Task>; epics: Map<string, Epic> } {
  const tasks = new Map<string, Task>();
  const epics = new Map<string, Epic>();
  for (const dirName of subdirs(EPICS_DIR)) {
    const dir = join(EPICS_DIR, dirName);
    const files = mdFiles(dir);
    const epicFile = files.find(f => basename(f) === 'EPIC.md');
    if (!epicFile) { err(rel(dir), 'epic folder has no EPIC.md'); continue; }
    const { fm, body } = parseDoc(readFileSync(epicFile, 'utf8'));
    const epic: Epic = {
      id: fm.id, title: fm.title, prefix: fm.prefix, dependsOn: list(fm.depends_on), groups: list(fm.criteria_groups),
      modules: list(fm.modules), discussed: fm.discussed ? String(fm.discussed) : null, verified: fm.verified ? String(fm.verified) : null,
      file: epicFile, dir, body,
    };
    if (!epic.id || !dirName.startsWith(epic.id + '-')) err(rel(epicFile), `epic id "${epic.id}" does not match folder "${dirName}"`);
    epics.set(epic.id, epic);
    for (const f of files) {
      if (isMetaFile(f)) continue;
      const where = rel(f);
      let parsed;
      try { parsed = parseDoc(readFileSync(f, 'utf8')); } catch (e: any) { err(where, e.message); continue; }
      const { fm: t, body: tb } = parsed;
      const task: Task = {
        id: t.id, title: t.title, epic: t.epic, kind: t.kind, area: t.area, size: t.size ?? 'standard', status: t.status, owner: t.owner ?? null,
        blockedBy: list(t.blocked_by).map(b => ({ id: b.replace(/#contract$/, ''), contract: b.endsWith('#contract') })),
        waitsOn: list(t.waits_on), placeholders: list(t.placeholders), questions: list(t.questions),
        decisions: list(t.decisions), settles: list(t.settles), related: list(t.related), touches: list(t.touches), criteria: list(t.criteria), refs: list(t.refs),
        produces: list(t.produces), consumes: list(t.consumes),
        contract: t.contract ?? null, decisionsSynced: t.decisions_synced ? String(t.decisions_synced) : null,
        ac: parseAC(tb, where), file: f, dir, fm: t, body: tb,
      };
      if (!task.id) { err(where, 'missing id'); continue; }
      if (!basename(f).startsWith(task.id + '-')) err(where, `file name must start with "${task.id}-"`);
      if (tasks.has(task.id)) err(where, `duplicate task id ${task.id}`);
      tasks.set(task.id, task);
    }
  }
  return { tasks, epics };
}

function loadDecisions(): Map<string, Decision> {
  const out = new Map<string, Decision>();
  for (const sub of Object.keys(CFG.decisions.kinds)) {
    for (const f of mdFiles(join(DECISIONS_DIR, sub))) {
      const where = rel(f);
      let parsed;
      try { parsed = parseDoc(readFileSync(f, 'utf8')); } catch (e: any) { err(where, e.message); continue; }
      const { fm, body } = parsed;
      const consequences = [...body.matchAll(/^- \*\*(C\d+)\*\*/gm)].map(m => m[1]);
      const d: Decision = { id: fm.id, title: fm.title, kind: fm.kind, status: fm.status, parent: fm.parent ?? null, date: fm.date ? String(fm.date) : null, scope: list(fm.scope), supersededBy: fm.superseded_by ?? null, consequences, file: f };
      if (!d.id) { err(where, 'missing id'); continue; }
      if (!basename(f).startsWith(d.id + '-')) err(where, `file name must start with "${d.id}-"`);
      if (d.kind !== sub) err(where, `kind "${d.kind}" but the file is in ${sub}/`);
      if (!(CFG.decisions.kinds[sub].ids ?? []).some(p => new RegExp(`^(?:${p})$`).test(d.id))) err(where, `id "${d.id}" does not match the ID patterns of ${sub} decisions (config decisions.kinds)`);
      if (!DECISION_STATUS.includes(d.status)) err(where, `status must be one of ${DECISION_STATUS.join(', ')}`);
      if (out.has(d.id)) err(where, `duplicate decision id ${d.id}`);
      out.set(d.id, d);
    }
  }
  return out;
}

function loadQuestions(): Map<string, Question> {
  const out = new Map<string, Question>();
  for (const f of mdFiles(QUESTIONS_DIR)) {
    const where = rel(f);
    const { fm } = parseDoc(readFileSync(f, 'utf8'));
    const q: Question = { id: fm.id, title: fm.title, status: fm.status, ask: fm.ask, blocks: list(fm.blocks), file: f };
    if (!QUESTION_STATUS.includes(q.status)) err(where, `status must be one of ${QUESTION_STATUS.join(', ')}`);
    if (out.has(q.id)) err(where, `duplicate question id ${q.id}`);
    out.set(q.id, q);
  }
  return out;
}

function loadCriteria(): Map<string, Criterion> {
  const out = new Map<string, Criterion>();
  if (!existsSync(CRITERIA_FILE)) return out;
  // Tab-separated: group, part, group title, criterion ID, text. Lines starting with # are comments.
  for (const line of readFileSync(CRITERIA_FILE, 'utf8').split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const [group, part, groupTitle, id, text] = line.split('\t');
    if (!id) continue;
    out.set(id, { group, part, groupTitle, id, text: text ?? '' });
  }
  return out;
}

// ---------- plans and ledgers ----------
// A plan is <delivery>/epics/<E>/plans/<ID>.md, committed on the task branch.
// Its `files` list feeds the conflict check; its steps name the AC they prove;
// its `## Ledger` records what happened during the build, including rulings.

interface Ruling { n: number; level: string; date: string; text: string; promoted: string | null; line: string }
interface Plan { file: string; exists: boolean; task: string | null; files: string[]; steps: { n: number; acs: number[]; title: string }[]; ledger: string[]; rulings: Ruling[] }

const planPath = (t: Task) => join(t.dir, 'plans', `${t.id}.md`);
const RULING_RE = new RegExp('^- \\*\\*R(\\d+)\\*\\*\\s*·\\s*(\\w+)\\s*·\\s*(\\d{4}-\\d{2}-\\d{2})\\s*·\\s*(.+?)(?:\\s*→\\s*(' + DEC_SRC + '))?\\s*$');

function parsePlan(text: string, file: string): Plan {
  const { fm, body } = parseDoc(text);
  const steps = [...body.matchAll(/^###\s+Step\s+(\d+)\s*·\s*([^·\n]*?)\s*·\s*(.+)$/gm)]
    .map(m => ({ n: Number(m[1]), acs: [...m[2].matchAll(/AC(\d+)/g)].map(x => Number(x[1])), title: m[3].trim() }));
  const ledgerText = section(body, 'Ledger') ?? '';
  const ledger = ledgerText.split('\n').filter(l => l.startsWith('- '));
  const rulings: Ruling[] = [];
  for (const l of ledger) { const m = l.match(RULING_RE); if (m) rulings.push({ n: Number(m[1]), level: m[2], date: m[3], text: m[4], promoted: m[5] ?? null, line: l }); }
  return { file, exists: true, task: fm.task ?? null, files: list(fm.files), steps, ledger, rulings };
}
const planCache = new Map<string, Plan>();
function planOf(t: Task): Plan {
  if (planCache.has(t.id)) return planCache.get(t.id)!;
  const f = planPath(t);
  let p: Plan = { file: f, exists: false, task: null, files: [], steps: [], ledger: [], rulings: [] };
  if (existsSync(f)) { try { p = parsePlan(readFileSync(f, 'utf8'), f); } catch (e: any) { err(rel(f), e.message); } }
  planCache.set(t.id, p);
  return p;
}
const isSmall = (t: Task) => t.size === 'small';
const needsPlan = (t: Task) => CFG.plan_kinds.includes(t.kind) && !(isSmall(t) && !CFG.small.plan);
// Review rounds a build needs before done.
const minReviews = (t: Task) => (isSmall(t) ? CFG.small.min_reviews : CFG.build.min_reviews);
const laneText = (t: Task) => `${t.size}: ${needsPlan(t) ? 'plan before code' : 'no plan'}, at least ${minReviews(t)} review round(s) in a build`;
// Epics whose tasks are added one at a time, so they need no discussion and no architecture ref.
const isLooseEpic = (id: string) => !!id && (id === CFG.ids.decision_epic || id === CFG.ids.backlog_epic);
const needsSource = (t: Task) => !isSmall(t) && t.epic !== CFG.ids.backlog_epic;

// ---------- git / GitHub ----------

function run(cmd: string, args: string[], timeout = 10000): string | null {
  try { return execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout, maxBuffer: 64 * 1024 * 1024 }); } catch { return null; }
}
const git = (args: string[]) => run('git', args);
const gh = (args: string[]) => (process.env.BOTSMAN_NO_GH === '1' ? null : run('gh', args, 15000));
const refExists = (r: string) => !!git(['rev-parse', '--verify', '--quiet', r])?.trim();
function resolveRef(branch: string): string | null {
  for (const r of [`${CFG.git.remote}/${branch}`, branch]) if (refExists(r)) return r;
  return null;
}
function baseRef(): string { const r = `${CFG.git.remote}/${CFG.git.base}`; return refExists(r) ? r : CFG.git.base; }
const currentBranch = () => git(['rev-parse', '--abbrev-ref', 'HEAD'])?.trim() ?? null;
const taskOfBranch = (b: string | null | undefined) => b?.match(BRANCH_RE)?.[1];

interface Work { branch: string; pr?: number; draft?: boolean; author?: string; updated?: string }
const later = (a?: string, b?: string) => (!a ? b : !b ? a : +new Date(a) >= +new Date(b) ? a : b);
const WORK_FROM_PULL_REQUESTS = 'open pull requests and local branches';
function workInFlight(): { byTask: Map<string, Work>; merged: Map<string, number>; source: string } {
  const byTask = new Map<string, Work>();
  const merged = new Map<string, number>();
  let source = 'local branches';
  const out = git(['for-each-ref', '--format=%(refname:short)%09%(committerdate:iso8601-strict)', `refs/heads/${BRANCH}`, `refs/remotes/${CFG.git.remote}/${BRANCH}`]);
  for (const line of (out ?? '').split('\n').filter(Boolean)) {
    const [ref, date] = line.split('\t');
    const b = ref.replace(new RegExp(`^${escRe(CFG.git.remote)}/`), '');
    const id = taskOfBranch(b);
    if (!id) continue;
    const cur = byTask.get(id);
    if (!cur) byTask.set(id, { branch: b, updated: date || undefined });
    else if (cur.branch === b) cur.updated = later(cur.updated, date || undefined);
  }
  // A branch whose pull request is merged is finished work, even while the branch is still on the remote.
  const done = gh(['pr', 'list', '--state', 'merged', '--limit', '200', '--json', 'number,headRefName']);
  if (done) {
    try {
      for (const pr of JSON.parse(done)) {
        const id = taskOfBranch(pr.headRefName);
        if (!id) continue;
        if (!merged.has(id)) merged.set(id, pr.number);
        if (byTask.get(id)?.branch === pr.headRefName) byTask.delete(id);
      }
    } catch { /* keep branches */ }
  }
  const prs = gh(['pr', 'list', '--state', 'open', '--limit', '200', '--json', 'number,headRefName,isDraft,author,updatedAt']);
  if (prs) {
    try {
      for (const pr of JSON.parse(prs)) {
        const id = taskOfBranch(pr.headRefName);
        if (id) byTask.set(id, { branch: pr.headRefName, pr: pr.number, draft: pr.isDraft, author: pr.author?.login, updated: later(byTask.get(id)?.branch === pr.headRefName ? byTask.get(id)?.updated : undefined, pr.updatedAt) });
      }
      source = WORK_FROM_PULL_REQUESTS;
    } catch { /* keep branches */ }
  }
  return { byTask, merged, source };
}

// ---------- state ----------

type Flag = 'blocked' | 'decision' | 'question' | 'stale';
interface State { flags: Flag[]; blockers: string[]; decisionsOpen: string[]; questionsOpen: string[]; stale: string[]; phase: 'done' | 'dropped' | 'review' | 'progress' | 'ready' | 'waiting'; work?: Work; idleDays?: number; idle: boolean }

function computeStates(tasks: Map<string, Task>, decisions: Map<string, Decision>, questions: Map<string, Question>, work: Map<string, Work>): Map<string, State> {
  const st = new Map<string, State>();
  for (const t of tasks.values()) {
    const blockers = t.blockedBy.filter(b => {
      const bt = tasks.get(b.id);
      if (!bt) return false; // reported by check
      if (bt.status === 'done' || bt.status === 'dropped') return false;
      if (b.contract && bt.contract === 'merged') return false;
      return true;
    }).map(b => (b.contract ? `${b.id}#contract` : b.id));
    const decisionsOpen = t.waitsOn.filter(d => decisions.get(d)?.status !== 'decided');
    const qs = new Set(t.questions);
    for (const q of questions.values()) if (q.blocks.includes(t.id)) qs.add(q.id);
    const questionsOpen = [...qs].filter(q => questions.get(q)?.status === 'open');
    const stale = [...t.decisions, ...t.waitsOn].filter(id => {
      const d = decisions.get(id);
      if (!d) return false;
      if (d.status === 'superseded' || d.status === 'rejected') return true;
      return !!(t.decisionsSynced && d.date && d.date > t.decisionsSynced);
    });
    const flags: Flag[] = [];
    if (blockers.length) flags.push('blocked');
    if (decisionsOpen.length) flags.push('decision');
    if (questionsOpen.length) flags.push('question');
    if (stale.length) flags.push('stale');
    const w = work.get(t.id);
    let phase: State['phase'];
    if (t.status === 'done') phase = 'done';
    else if (t.status === 'dropped') phase = 'dropped';
    else if (w?.pr && !w.draft) phase = 'review';
    else if (w) phase = 'progress';
    else phase = flags.length ? 'waiting' : 'ready';
    const inFlight = phase === 'progress' || phase === 'review';
    const idleDays = inFlight && w?.updated && !isNaN(+new Date(w.updated)) ? Math.max(0, Math.floor((Date.now() - +new Date(w.updated)) / 86400e3)) : undefined;
    const idle = idleDays !== undefined && CFG.claims.stale_days > 0 && idleDays >= CFG.claims.stale_days;
    st.set(t.id, { flags, blockers, decisionsOpen, questionsOpen, stale, phase, work: w, idleDays, idle });
  }
  return st;
}

// ---------- graph ----------

function dependents(tasks: Map<string, Task>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const t of tasks.values()) for (const b of t.blockedBy) {
    if (!out.has(b.id)) out.set(b.id, []);
    out.get(b.id)!.push(t.id);
  }
  return out;
}

function findCycles(tasks: Map<string, Task>): string[][] {
  const color = new Map<string, number>();
  const stack: string[] = [];
  const cycles: string[][] = [];
  const visit = (id: string) => {
    color.set(id, 1); stack.push(id);
    for (const b of tasks.get(id)?.blockedBy ?? []) {
      if (!tasks.has(b.id)) continue;
      const c = color.get(b.id) ?? 0;
      if (c === 1) cycles.push([...stack.slice(stack.indexOf(b.id)), b.id]);
      else if (c === 0) visit(b.id);
    }
    stack.pop(); color.set(id, 2);
  };
  for (const id of tasks.keys()) if (!color.get(id)) visit(id);
  return cycles;
}

const open = (t: Task) => t.status !== 'done' && t.status !== 'dropped';

// Longest chain of open tasks that depend on this one (counted in tasks, this one included).
function chainLengths(tasks: Map<string, Task>, deps: Map<string, string[]>): Map<string, number> {
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  const len = (id: string): number => {
    if (memo.has(id)) return memo.get(id)!;
    if (visiting.has(id)) return 0; // cycle: reported by check
    visiting.add(id);
    let best = 0;
    for (const d of deps.get(id) ?? []) { const dt = tasks.get(d); if (dt && open(dt)) best = Math.max(best, len(d)); }
    visiting.delete(id);
    memo.set(id, best + 1);
    return best + 1;
  };
  for (const id of tasks.keys()) len(id);
  return memo;
}

// All open tasks downstream of this one.
function downstream(id: string, tasks: Map<string, Task>, deps: Map<string, string[]>): Set<string> {
  const seen = new Set<string>();
  const walk = (x: string) => { for (const d of deps.get(x) ?? []) if (!seen.has(d) && tasks.get(d) && open(tasks.get(d)!)) { seen.add(d); walk(d); } };
  walk(id);
  return seen;
}

// Every task upstream of this one (through blocked_by, contract edges included).
function upstream(id: string, tasks: Map<string, Task>): Set<string> {
  const seen = new Set<string>();
  const walk = (x: string) => { for (const b of tasks.get(x)?.blockedBy ?? []) if (!seen.has(b.id)) { seen.add(b.id); walk(b.id); } };
  walk(id);
  return seen;
}

// Wave = depth in the graph of open tasks: wave 0 has no open task blockers.
function waves(tasks: Map<string, Task>): Map<string, number> {
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  const w = (id: string): number => {
    if (memo.has(id)) return memo.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    let best = -1;
    for (const b of tasks.get(id)!.blockedBy) { const bt = tasks.get(b.id); if (bt && open(bt)) best = Math.max(best, w(b.id)); }
    visiting.delete(id);
    memo.set(id, best + 1);
    return best + 1;
  };
  for (const [id, t] of tasks) if (open(t)) w(id);
  return memo;
}

// Breakdown waves for epics: wave 1 = every epic it depends on already has tasks.
function epicWaves(ctx: Ctx): Map<string, number> {
  const has = (e: string) => [...ctx.tasks.values()].some(t => t.epic === e);
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  const w = (id: string): number => {
    if (has(id)) return 0;
    if (memo.has(id)) return memo.get(id)!;
    if (visiting.has(id)) return 1;
    visiting.add(id);
    let best = 0;
    for (const d of ctx.epics.get(id)?.dependsOn ?? []) if (ctx.epics.has(d)) best = Math.max(best, w(d));
    visiting.delete(id);
    memo.set(id, best + 1);
    return best + 1;
  };
  for (const id of ctx.epics.keys()) w(id);
  return new Map([...ctx.epics.keys()].map(id => [id, w(id)]));
}

// ---------- context ----------

interface Ctx {
  tasks: Map<string, Task>; epics: Map<string, Epic>; decisions: Map<string, Decision>; questions: Map<string, Question>;
  criteria: Map<string, Criterion>; states: Map<string, State>; deps: Map<string, string[]>; chain: Map<string, number>; workSource: string;
  merged: Map<string, number>; // task → its merged pull request
}

function load(withWork = true): Ctx {
  const { tasks, epics } = loadTasks();
  const decisions = loadDecisions();
  const questions = loadQuestions();
  const criteria = loadCriteria();
  const { byTask, merged, source } = withWork ? workInFlight() : { byTask: new Map<string, Work>(), merged: new Map<string, number>(), source: 'not read' };
  const states = computeStates(tasks, decisions, questions, byTask);
  const deps = dependents(tasks);
  const chain = chainLengths(tasks, deps);
  return { tasks, epics, decisions, questions, criteria, states, deps, chain, workSource: source, merged };
}

// ---------- decisions a task must apply ----------
// must    : listed on the task, or decided with a scope that names a module the task writes
//           (and that module is not one of the broad ones in config scope.broad).
// maybe   : decided, and the scope meets the task only through a broad module or a :read module.
// general : decided with scope `all`: rules for every task, read once.

type Tier = 'must' | 'maybe' | 'general';
interface Rel { id: string; tier: Tier; why: string }
const TIER_RANK: Record<Tier, number> = { must: 0, maybe: 1, general: 2 };

function relevantDecisions(ctx: Ctx, id: string): Rel[] {
  const t = ctx.tasks.get(id)!;
  const broad = new Set(CFG.scope.broad);
  const writes = t.touches.filter(m => !m.endsWith(':read'));
  const reads = t.touches.filter(m => m.endsWith(':read')).map(m => m.replace(/:read$/, ''));
  const specific = new Set(writes.filter(m => !broad.has(m)));
  const loose = new Set([...writes.filter(m => broad.has(m)), ...reads]);
  const out = new Map<string, Rel>();
  const put = (d: string, tier: Tier, why: string) => { const cur = out.get(d); if (!cur || TIER_RANK[tier] < TIER_RANK[cur.tier]) out.set(d, { id: d, tier, why }); };
  for (const d of t.decisions) put(d, 'must', 'listed in decisions');
  for (const d of t.waitsOn) put(d, 'must', 'listed in waits_on');
  for (const d of t.placeholders) put(d, 'must', 'placeholder');
  for (const d of t.settles) put(d, 'must', 'this task settles it');
  const appliedUp = new Map<string, string>();
  for (const u of upstream(id, ctx.tasks)) for (const d of ctx.tasks.get(u)?.decisions ?? []) if (!appliedUp.has(d)) appliedUp.set(d, u);
  for (const dec of ctx.decisions.values()) {
    if (dec.status !== 'decided' || out.get(dec.id)?.tier === 'must') continue;
    const up = appliedUp.has(dec.id) ? `applied upstream in ${appliedUp.get(dec.id)}; ` : '';
    const hit = dec.scope.filter(s => specific.has(s));
    if (hit.length) { put(dec.id, 'must', `${up}scope ${hit.join(', ')}`); continue; }
    const soft = dec.scope.filter(s => loose.has(s));
    if (soft.length) { put(dec.id, 'maybe', `${up}scope ${soft.join(', ')}`); continue; }
    if (dec.scope.includes('all')) put(dec.id, 'general', `${up}scope all`);
  }
  return [...out.values()].sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier] || a.id.localeCompare(b.id, 'en', { numeric: true }));
}

// Decision ids named in bold in the task's "Decisions applied" section.
function appliedIds(t: Task): Set<string> {
  const s = section(t.body, 'Decisions applied') ?? '';
  return new Set([...s.matchAll(new RegExp('\\*\\*(' + DEC_SRC + ')(?:/C\\d+)?\\*\\*', 'g'))].map(m => m[1]));
}

// Must-tier decisions that are decided (or placeholders) but not answered in "Decisions applied".
function coverageMissing(ctx: Ctx, t: Task): string[] {
  const applied = appliedIds(t);
  return relevantDecisions(ctx, t.id)
    .filter(r => r.tier === 'must' && !applied.has(r.id))
    .filter(r => ctx.decisions.get(r.id)?.status === 'decided' || t.placeholders.includes(r.id))
    .map(r => r.id);
}

// AC that lack the evidence their verify method needs.
function evidenceProblems(t: Task): { errors: string[]; warns: string[] } {
  const errors: string[] = [], warns: string[] = [];
  for (const a of t.ac) {
    if (a.struck) continue;
    const kinds = a.evidence.map(e => e.match(/^(\w+):/)?.[1] ?? '');
    for (const v of a.verify) {
      const want = EVIDENCE_FOR[v];
      if (want && !kinds.some(k => want.includes(k))) errors.push(`AC${a.n}: verify ${v} needs evidence "→ ${want[0]}: …"`);
    }
    for (const e of a.evidence) {
      const m = e.match(/^(\w+):\s*(\S+)/);
      if (!m) { errors.push(`AC${a.n}: evidence "${e}" must be "kind: value"`); continue; }
      if (!['test', 'ci', 'manual', 'review', 'doc'].includes(m[1])) errors.push(`AC${a.n}: evidence kind "${m[1]}" must be test, ci, manual, review or doc`);
      if ((m[1] === 'test' || m[1] === 'doc') && !/^https?:/.test(m[2])) {
        const path = m[2].replace(/[:#].*$/, '');
        if (!existsSync(join(ROOT, path))) warns.push(`AC${a.n}: evidence file ${path} not found in this checkout`);
      }
    }
  }
  return { errors, warns };
}

function planProblems(t: Task): { errors: string[]; warns: string[] } {
  const errors: string[] = [], warns: string[] = [];
  const p = planOf(t);
  if (!p.exists) { errors.push(`no plan: write ${rel(p.file)} (template ${DELIVERY_REL}/_templates/plan.md)`); return { errors, warns }; }
  if (p.task !== t.id) errors.push(`plan task "${p.task}" is not ${t.id}`);
  if (!p.files.length) warns.push('plan lists no files: the conflict check cannot see it');
  if (!p.steps.length) errors.push('plan has no "### Step n · ACn · title" steps');
  const covered = new Set(p.steps.flatMap(s => s.acs));
  const missing = t.ac.filter(a => !a.struck && !covered.has(a.n)).map(a => `AC${a.n}`);
  if (missing.length) errors.push(`no plan step proves ${missing.join(', ')}`);
  return { errors, warns };
}

// ---------- plan versions and approvals ----------
// A committed plan is not an approved one. `botsman approve` records who said yes, when and in which words, for one
// version of the plan and of the task. Any later change to either makes the approval out of date. The version leaves out
// what a build writes by itself: the entries of the ledger, ticks and evidence, status, owner and the log.

const digest = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);
const tidy = (s: string) => s.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
function withoutSection(text: string, title: string): string {
  const lines = text.split('\n');
  const i = lines.findIndex(l => new RegExp(`^##\\s+${escRe(title)}\\b`, 'i').test(l));
  if (i < 0) return text;
  let j = i + 1;
  while (j < lines.length && !/^##\s/.test(lines[j])) j++;
  return [...lines.slice(0, i), ...lines.slice(j)].join('\n');
}
// Only the entries of the ledger are left out, not everything below its heading: a step added at the end of the file counts.
function withoutEntries(text: string): string {
  let inside = false, entry = false;
  return text.split('\n').filter(l => {
    if (/^##\s/.test(l)) { inside = /^##\s+Ledger\b/i.test(l); entry = false; return !inside; }
    if (!inside) return true;
    entry = /^- /.test(l) || (entry && /^\s+\S/.test(l));
    return !entry;
  }).join('\n');
}
const planTextVersion = (text: string) => digest(tidy(withoutEntries(text.replace(/\r\n/g, '\n'))));
const planVersion = (t: Task) => (existsSync(planPath(t)) ? planTextVersion(readFileSync(planPath(t), 'utf8')) : '');
function taskVersion(t: Task): string {
  const fm = Object.entries(t.fm).filter(([k]) => !['status', 'owner', 'contract', 'decisions_synced'].includes(k)).sort(([a], [b]) => a.localeCompare(b));
  const body = withoutSection(t.body, 'Log').split('\n').filter(l => !/^\s+→\s/.test(l)).join('\n').replace(/^(\s*- )\[x\]/gim, '$1[ ]');
  return digest(JSON.stringify(fm) + '\n' + tidy(body));
}

interface Approval { plan: string; task: string; at: string; by: string; words: string }
const APPROVAL_RE = /^- \*\*Approved\*\* · plan ([0-9a-f]{12}) · task ([0-9a-f]{12}) · (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) · by (.+?) · "(.*)"\s*$/;
// The last approval in the ledger, and whether it still covers the plan and the task as they are now.
function approvalOf(t: Task): { last: Approval | null; current: boolean } {
  const m = planOf(t).ledger.map(l => l.match(APPROVAL_RE)).filter(Boolean).at(-1);
  if (!m) return { last: null, current: false };
  const last = { plan: m[1], task: m[2], at: m[3], by: m[4], words: m[5] };
  return { last, current: last.plan === planVersion(t) && last.task === taskVersion(t) };
}
const approvalGone = (t: Task) => { const { last } = approvalOf(t); return `${last!.by} approved another version on ${last!.at} (the ${last!.plan === planVersion(t) ? 'task' : 'plan'} changed since): show the change and ask again`; };
// Never shortens: this carries a person's words and the reasons of an evaluator.
const oneLine = (s: string) => s.replace(/\s+/g, ' ').replace(/"/g, "'").replace(/ · /g, ', ').trim();

function cmdApprove(ctx: Ctx, t: Task): number {
  const by = optVal('--by'), words = optVal('--words');
  if (!by?.trim() || !words?.trim()) { console.error('usage: approve <TASK> --by "<who said yes>" --words "<what they said>"\nIt records a yes the person already gave to this version of the plan. It does not replace asking.'); return 1; }
  const lines = gate(ctx, 'plan', t.id).filter(l => l.level === 'fail').map(l => l.msg);
  if (!planOf(t).exists && !lines.length) lines.push(`${t.id} has no plan, so there is nothing to approve`);
  const spec = regattaSpec(t);
  if (spec.exists) lines.push(...spec.errors);
  if (lines.length) { for (const m of new Set(lines)) console.log(`✖ ${m}`); console.log(`\n${t.id}: not recorded. Fix the plan, show it again, then approve it.`); return 1; }
  const have = approvalOf(t);
  if (have.current) { console.log(`${t.id}: ${have.last!.by} already approved this version (plan ${have.last!.plan}) on ${have.last!.at}`); return 0; }
  for (const f of [...spec.checks.flatMap(c => c.path ?? []), ...spec.protect]) if (!existsSync(join(ROOT, f))) console.log(`⚠ ${f} does not exist yet: it has to be written and committed before a Regatta starts`);
  addToLedger(planPath(t), `- **Approved** · plan ${planVersion(t)} · task ${taskVersion(t)} · ${nowStamp()} · by ${oneLine(by)} · "${oneLine(words)}"`);
  console.log(`${t.id}: recorded the yes of ${oneLine(by)} for plan ${planVersion(t)}. Commit ${rel(planPath(t))}.`);
  return 0;
}

// Architectural rulings with no decision yet (or pointing at a decision that does not exist).
const unpromoted = (t: Task, decisions?: Map<string, Decision>) => planOf(t).rulings.filter(r => r.level === 'architectural' && (!r.promoted || (decisions && !decisions.has(r.promoted))));

// ---------- check ----------

const moduleOk = (m: string) => !CFG.modules.length || CFG.modules.includes(m);

function check(ctx: Ctx) {
  const { tasks, epics, decisions, questions, criteria } = ctx;
  const traceOk = (tr: string): boolean => {
    if (tr === 'own') return true;
    if (CRITERION_RE.test(tr)) return criteria.size === 0 || criteria.has(tr);
    if (/^\d+\.\d+[-–]\d+\.\d+$/.test(tr)) return true;
    if (EXTRA_TRACES.some(re => re.test(tr))) return true;
    const m = tr.match(DEC_TRACE_RE);
    if (m) { const d = decisions.get(m[1]); const c = m[m.length - 1]; return !!d && (!c || d.consequences.includes(c)); }
    return false;
  };

  // Who produces what (dropped tasks produce nothing).
  const producers = new Map<string, string[]>();
  for (const t of tasks.values()) if (t.status !== 'dropped') for (const p of t.produces) {
    if (!producers.has(p)) producers.set(p, []);
    producers.get(p)!.push(t.id);
  }

  for (const t of tasks.values()) {
    const w = rel(t.file);
    if (!t.title) err(w, 'missing title');
    if (t.status === 'todo' && ctx.merged.has(t.id) && !ctx.states.get(t.id)?.work) warn(w, `PR #${ctx.merged.get(t.id)} is merged but the task is not done: finish it with /botsman done (evidence, status: done)`);
    if (!epics.has(t.epic)) err(w, `unknown epic ${t.epic}`);
    else if (!t.id.startsWith(epics.get(t.epic)!.prefix + '-')) err(w, `id must use the epic prefix ${epics.get(t.epic)!.prefix}`);
    if (!KINDS.includes(t.kind)) err(w, `kind must be one of ${KINDS.join(', ')}`);
    if (!AREAS.includes(t.area)) err(w, `area must be one of ${AREAS.join(', ')}`);
    if (!TASK_STATUS.includes(t.status)) err(w, `status must be one of ${TASK_STATUS.join(', ')} (other states are computed)`);
    if (!SIZES.includes(t.size)) err(w, `size must be one of ${SIZES.join(', ')}`);
    if (isSmall(t)) {
      const n = t.ac.filter(a => !a.struck).length;
      if (n > CFG.small.max_ac) err(w, `size is small but it has ${n} AC (config small.max_ac is ${CFG.small.max_ac}): make it standard, or split it`);
      if (t.contract != null) err(w, 'size is small but it publishes a contract: a contract task is standard');
    }
    for (const b of t.blockedBy) {
      const bt = tasks.get(b.id);
      if (!bt) { isDecisionId(b.id) ? err(w, `${b.id} is a decision: put it in waits_on, not blocked_by`) : err(w, `blocked_by: unknown task ${b.id}`); continue; }
      if (b.contract && bt.contract == null) err(w, `blocked_by ${b.id}#contract, but ${b.id} has no "contract:" field`);
    }
    for (const r of t.related) if (!tasks.has(r)) err(w, `related: unknown task ${r}`);
    if (t.settles.length && !['decision', 'spike'].includes(t.kind)) warn(w, 'settles is for decision and spike tasks');
    for (const k of ['waitsOn', 'placeholders', 'decisions', 'settles'] as const) for (const d of t[k]) if (!decisions.has(d)) err(w, `${k}: unknown decision ${d}`);
    for (const q of t.questions) if (!questions.has(q)) err(w, `questions: unknown question ${q}`);
    for (const d of t.waitsOn) if (decisions.get(d)?.status === 'decided') warn(w, `${d} is decided: move it from waits_on to decisions and apply it (/botsman decide ${d})`);
    for (const d of t.placeholders) if (decisions.get(d)?.status === 'decided') warn(w, `${d} is decided: replace the placeholder values and move it to decisions`);
    for (const d of [...t.decisions, ...t.waitsOn]) {
      const dec = decisions.get(d);
      if (dec && (dec.status === 'superseded' || dec.status === 'rejected')) warn(w, `relies on ${d}, which is ${dec.status}${dec.supersededBy ? ' by ' + dec.supersededBy : ''}: re-check the task (stale)`);
      else if (dec && t.decisionsSynced && dec.date && dec.date > t.decisionsSynced) warn(w, `${d} changed on ${dec.date}, after decisions_synced ${t.decisionsSynced} (stale)`);
    }
    if (!t.touches.length) warn(w, 'touches is empty');
    for (const m of t.touches) if (!moduleOk(m.replace(/:read$/, ''))) err(w, `touches: unknown module ${m} (config modules)`);
    if (needsSource(t) && !t.refs.length && !t.criteria.length) warn(w, 'no refs and no criteria: link the requirement or the doc this task builds');
    if (!/^##\s+Requirements/m.test(t.body)) err(w, 'missing "## Requirements"');

    // produces / consumes
    for (const a of [...t.produces, ...t.consumes]) {
      const k = a.match(/^([a-z]+):\S+$/)?.[1];
      if (!k) err(w, `artifact "${a}" must be kind:name`);
      else if (!ARTIFACT_KINDS.includes(k)) warn(w, `artifact kind "${k}" is not one of ${ARTIFACT_KINDS.join(', ')}`);
    }
    if (t.status !== 'dropped') for (const a of t.produces) if ((producers.get(a) ?? []).length > 1 && producers.get(a)![0] === t.id) err(w, `${a} is produced by ${producers.get(a)!.join(' and ')}: one producer per artifact`);
    if (t.status !== 'dropped') {
      const up = upstream(t.id, tasks);
      for (const a of t.consumes) {
        const by = (producers.get(a) ?? []).filter(p => p !== t.id);
        if (!by.length) { warn(w, `consumes ${a}, but no task produces it (an epic not broken down yet, or a missing task)`); continue; }
        for (const p of by) if (!up.has(p) && tasks.get(p)!.status !== 'done') warn(w, `consumes ${a} from ${p}, which is not upstream: add ${p}${a.startsWith('contract:') ? '#contract' : ''} to blocked_by`);
      }
    }

    // AC
    const live = t.ac.filter(a => !a.struck);
    if (!live.length) err(w, 'no acceptance criteria');
    const nums = new Set<number>();
    for (const a of t.ac) {
      if (nums.has(a.n)) err(w, `AC${a.n} used twice`);
      nums.add(a.n);
      if (a.struck) continue;
      for (const tr of a.trace) if (!traceOk(tr)) err(w, `AC${a.n}: unknown trace "${tr}" (a ${REQ} criterion, a decision with an optional /Cn, a form from config requirements.traces, or own)`);
      for (const v of a.verify) if (!VERIFY.includes(v)) err(w, `AC${a.n}: verify "${v}" must be one of ${VERIFY.join(', ')}`);
      if (!a.text.trim()) err(w, `AC${a.n}: empty`);
      for (const re of VAGUE) if (re.test(a.text)) { warn(w, `AC${a.n}: vague wording "${a.text.match(re)![0]}": state the observable result`); break; }
      if (t.status === 'done' && !a.done) err(w, `status is done but AC${a.n} is not checked`);
    }
    if (t.kind === 'code' && live.length && !live.some(a => NEGATIVE.test(a.text)))
      warn(w, 'code task has no negative AC (what is refused, and what stays unchanged)');

    // Gates for work that has started (owner set) or finished (done).
    if (t.status === 'done' || (t.owner && t.status === 'todo')) {
      const hard = t.status === 'done';
      const report = (on: boolean, msg: string) => { if (on) (hard ? err : warn)(w, msg); };
      if (CFG.gates.decision_coverage) { const miss = coverageMissing(ctx, t); report(miss.length > 0, `"Decisions applied" does not answer ${miss.join(', ')} (apply it, or say why it does not apply)`); }
      if (CFG.gates.plan && needsPlan(t)) { const pp = planProblems(t); for (const m of pp.errors) report(true, m); for (const m of pp.warns) warn(w, m); }
    }
    if (t.status === 'done') {
      if (CFG.gates.evidence) { const ev = evidenceProblems(t); for (const m of ev.errors) err(w, m); for (const m of ev.warns) warn(w, m); }
      if (CFG.gates.rulings) for (const r of unpromoted(t, decisions)) err(w, `ruling R${r.n} is architectural and ${r.promoted ? `points at ${r.promoted}, which does not exist` : 'not promoted'}: record it with /botsman decide new, then "botsman ledger ${t.id} --promote R${r.n} --to <DECISION>"`);
    }
  }

  // Plans whose task is unknown.
  for (const e of epics.values()) for (const f of mdFiles(join(e.dir, 'plans'))) {
    const id = basename(f, '.md');
    if (!tasks.has(id)) err(rel(f), `plan for unknown task ${id}`);
  }

  for (const e of epics.values()) {
    const w = rel(e.file);
    for (const d of e.dependsOn) if (!epics.has(d)) err(w, `depends_on: unknown epic ${d}`);
    for (const m of e.modules) if (!moduleOk(m)) err(w, `modules: unknown module ${m} (config modules)`);
    const ts = [...tasks.values()].filter(t => t.epic === e.id && t.status !== 'dropped');
    if (e.discussed) {
      const disc = section(e.body, 'Discussion');
      if (!disc || !/^- /m.test(disc)) err(w, 'discussed is set but "## Discussion" has no entries');
    } else if (ts.length && CFG.gates.discuss && !isLooseEpic(e.id)) {
      warn(w, `broken down without a discussion: run /botsman discuss ${e.id} to record its gray areas`);
    }
    if (CFG.gates.epic_verification) {
      const allDone = ts.length > 0 && ts.every(t => t.status === 'done');
      const report = join(e.dir, 'VERIFICATION.md');
      if (e.verified && !existsSync(report)) err(w, 'verified is set but VERIFICATION.md is missing');
      if (allDone && !e.verified) warn(w, `every task is done: run /botsman verify ${e.id}`);
      if (e.verified && ts.some(t => t.status !== 'done')) warn(w, `verified on ${e.verified}, but it has open tasks again: verify it again when they are done`);
    }
  }
  for (const q of questions.values()) for (const b of q.blocks) if (!tasks.has(b)) err(rel(q.file), `blocks: unknown task ${b}`);
  for (const d of decisions.values()) if (d.parent && !decisions.has(d.parent)) err(rel(d.file), `parent: unknown decision ${d.parent}`);
  for (const d of decisions.values()) for (const m of d.scope) if (m !== 'all' && !moduleOk(m)) err(rel(d.file), `scope: unknown module ${m} (config modules)`);
  for (const c of findCycles(tasks)) err('graph', `cycle: ${c.join(' → ')}`);

  // Ready tasks must pass the Definition of Ready on top of the checks above.
  for (const [id, s] of ctx.states) if (s.phase === 'ready') {
    const t = tasks.get(id)!;
    if (t.ac.some(a => !a.struck && a.trace.length === 0)) err(rel(t.file), 'ready task has an AC with no trace');
  }
}

// ---------- coverage ----------

function coverage(ctx: Ctx): Map<string, string[]> {
  const cov = new Map<string, string[]>();
  for (const c of ctx.criteria.keys()) cov.set(c, []);
  const add = (c: string, ref: string) => { if (cov.has(c) && !cov.get(c)!.includes(ref)) cov.get(c)!.push(ref); };
  for (const t of ctx.tasks.values()) {
    if (t.status === 'dropped') continue;
    for (const a of t.ac) {
      if (a.struck) continue;
      for (const tr of a.trace) {
        const r = tr.match(/^(\d+)\.(\d+)[-–]\1?\.?(\d+)$/) || tr.match(/^(\d+)\.(\d+)[-–](\d+)\.(\d+)$/);
        if (/^\d+\.\d+$/.test(tr)) add(tr, `${t.id}/AC${a.n}`);
        else if (r) { const card = r[1]; const from = Number(r[2]); const to = Number(r[r.length - 1]); for (let i = from; i <= to; i++) add(`${card}.${i}`, `${t.id}/AC${a.n}`); }
      }
    }
  }
  return cov;
}

// ---------- output helpers ----------

const PHASE_LABEL: Record<State['phase'], string> = { done: '✅ done', dropped: '🗑 dropped', review: '👀 in review', progress: '🔨 in progress', ready: '🟢 ready', waiting: '⏳ waiting' };

function flagText(s: State): string {
  const parts: string[] = [];
  if (s.blockers.length) parts.push(`⛔ ${s.blockers.join(', ')}`);
  if (s.decisionsOpen.length) parts.push(`⚖️ ${s.decisionsOpen.join(', ')}`);
  if (s.questionsOpen.length) parts.push(`❓ ${s.questionsOpen.join(', ')}`);
  if (s.stale.length) parts.push(`♻️ ${s.stale.join(', ')}`);
  return parts.join(' · ');
}
const link = (from: string, file: string, text: string) => `[${text}](${relative(from, file).split('\\').join('/')})`;
const esc = (s: string) => String(s ?? '').replace(/\|/g, '\\|');
const GENERATED = (cmd: string) => `<!-- Generated by \`${RUN} ${cmd}\` on ${nowStamp()} UTC. Local only (in .gitignore): do not edit. -->\n\n`;
const who = (s: State) => (s.work?.author ? ' @' + s.work.author : '');
const claimOf = (s: State) => `${s.work?.pr ? 'PR #' + s.work.pr : s.work?.branch ?? ''}${who(s)}`;
// Claims with no commit and no pull request activity for config claims.stale_days, oldest first.
const idleClaims = (ctx: Ctx) => [...ctx.states].filter(([, s]) => s.idle).sort((a, b) => b[1].idleDays! - a[1].idleDays!);
const idleLine = (ctx: Ctx, id: string, s: State) => `${id}  ${ctx.tasks.get(id)!.title}  — ${PHASE_LABEL[s.phase]}, ${claimOf(s)}, no activity for ${s.idleDays} day(s)`;

// What --json prints for a task.
function taskJson(ctx: Ctx, t: Task) {
  const s = ctx.states.get(t.id)!;
  return {
    id: t.id, title: t.title, epic: t.epic, kind: t.kind, area: t.area, size: t.size, status: t.status, owner: t.owner, file: rel(t.file),
    phase: s.phase, flags: s.flags, blockers: s.blockers, decisions_open: s.decisionsOpen, questions_open: s.questionsOpen, stale: s.stale,
    work: s.work ? { branch: s.work.branch, pr: s.work.pr ?? null, draft: s.work.draft ?? null, author: s.work.author ?? null, updated: s.work.updated ?? null, idle_days: s.idleDays ?? null, idle: s.idle } : null,
    needs_plan: needsPlan(t), min_reviews: minReviews(t), chain: ctx.chain.get(t.id) ?? 0,
    blocked_by: t.blockedBy.map(b => (b.contract ? `${b.id}#contract` : b.id)), touches: t.touches, produces: t.produces, consumes: t.consumes,
    ac: t.ac.filter(a => !a.struck).map(a => ({ n: a.n, done: a.done, trace: a.trace, verify: a.verify, evidence: a.evidence })),
  };
}

function writeWork(id: string, name: string, text: string): string {
  const dir = join(WORK_DIR, id);
  mkdirSync(dir, { recursive: true });
  const f = join(dir, name);
  writeFileSync(f, text);
  return f;
}

// ---------- next ----------

interface Ranked { id: string; chain: number; unlocks: number; downstream: number; overlap: string[]; reasons: string[] }

function rank(ctx: Ctx, area?: string): { ready: Ranked[]; inFlight: string[] } {
  const inFlight = [...ctx.states].filter(([, s]) => s.phase === 'progress' || s.phase === 'review').map(([id]) => id);
  const busyModules = new Map<string, string>();
  for (const id of inFlight) for (const m of ctx.tasks.get(id)!.touches) busyModules.set(m.replace(/:read$/, ''), id);
  const ready: Ranked[] = [];
  for (const [id, s] of ctx.states) {
    if (s.phase !== 'ready') continue;
    const t = ctx.tasks.get(id)!;
    if (area && t.area !== area) continue;
    const ds = downstream(id, ctx.tasks, ctx.deps);
    // Tasks that become free of task blockers once this one is done.
    const unlocks = (ctx.deps.get(id) ?? []).filter(d => {
      const ds2 = ctx.states.get(d);
      return ds2 && ds2.phase === 'waiting' && ds2.blockers.every(b => b.replace(/#contract$/, '') === id);
    }).length;
    const overlap = t.touches.filter(m => !m.endsWith(':read') && busyModules.has(m)).map(m => `${m} (${busyModules.get(m)})`);
    const reasons: string[] = [];
    reasons.push(`chain of ${ctx.chain.get(id)} task(s) behind it`);
    if (unlocks) reasons.push(`frees ${unlocks} task(s) right away`);
    if (ds.size) reasons.push(`${ds.size} task(s) downstream`);
    const contractDeps = t.contract === 'pending' ? (ctx.deps.get(id) ?? []).filter(d => ctx.tasks.get(d)!.blockedBy.some(b => b.id === id && b.contract)) : [];
    if (contractDeps.length) reasons.push(`merge the contract first: frees ${contractDeps.join(', ')}`);
    if (overlap.length) reasons.push(`⚠ touches ${overlap.join(', ')} — someone is working there`);
    ready.push({ id, chain: ctx.chain.get(id)!, unlocks, downstream: ds.size, overlap, reasons });
  }
  ready.sort((a, b) => (a.overlap.length ? 1 : 0) - (b.overlap.length ? 1 : 0) || b.chain - a.chain || b.unlocks - a.unlocks || b.downstream - a.downstream || a.id.localeCompare(b.id));
  return { ready, inFlight };
}

// Open decisions and questions, by how much waiting work they hold.
function holders(ctx: Ctx, area?: string): [string, Set<string>][] {
  const h = new Map<string, Set<string>>();
  for (const [id, s] of ctx.states) {
    if (s.phase !== 'waiting' || (area && ctx.tasks.get(id)!.area !== area)) continue;
    for (const x of [...s.decisionsOpen, ...s.questionsOpen]) {
      if (!h.has(x)) h.set(x, new Set());
      h.get(x)!.add(id);
      for (const d of downstream(id, ctx.tasks, ctx.deps)) h.get(x)!.add(d);
    }
  }
  return [...h].sort((a, b) => b[1].size - a[1].size);
}
function holderLine(ctx: Ctx, id: string, size: number): string {
  const d = ctx.decisions.get(id); const q = ctx.questions.get(id);
  const by = [...ctx.tasks.values()].filter(t => t.settles.includes(id)).map(t => `${t.id} (${PHASE_LABEL[ctx.states.get(t.id)!.phase]})`);
  return `${id}  ${d?.title ?? q?.title ?? ''}  [${d ? d.kind + ', ' + d.status : 'question, ask ' + q?.ask}] — holds ${size} task(s)${by.length ? ' · settled by ' + by.join(', ') : answeredBy(d?.kind) ? ` · ${answeredBy(d?.kind)} to answer` : ''}`;
}

// ---------- the way on: no answer is a dead end ----------

// The sections of an epic a breakdown cannot do without. "blank" still has the text of the template, or none; "missing"
// has no such heading, which a project with epics of its own shape may want.
function epicGaps(e: Epic): { blank: string[]; missing: string[] } {
  const file = join(DELIVERY, '_templates', 'epic.md');
  const tpl = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const blank: string[] = [], missing: string[] = [];
  for (const name of ['Goal', 'Scope', 'Exit criteria']) {
    const text = section(e.body, name);
    if (text === null) { if (name !== 'Scope') missing.push(name); }
    else if (!text || text === section(tpl, name)) blank.push(name);
  }
  return { blank, missing };
}

// What to do when no task can be taken: each line says what is in the way and names the command that moves it.
function wayOn(ctx: Ctx, area?: string): string[] {
  if (!ctx.epics.size) return [intakeData(ctx).next];
  const out: string[] = [];
  const some = (ids: string[], n = 3) => ids.slice(0, n).join(', ') + (ids.length > n ? ` and ${ids.length - n} more` : '');
  const tasks = [...ctx.tasks.values()];
  const inPhase = (p: State['phase']) => tasks.filter(t => ctx.states.get(t.id)!.phase === p && (!area || t.area === area)).map(t => t.id);
  if (area) {
    const others = rank(ctx).ready;
    if (!AREAS.includes(area)) out.push(`"${area}" is not an area of this project (${AREAS.join(', ')}).`);
    else if (!tasks.some(t => t.area === area)) out.push(`No task has the area ${area}.`);
    if (others.length) out.push(`${others.length} task(s) are ready in other areas (${[...new Set(others.map(r => ctx.tasks.get(r.id)!.area))].join(', ')}): /botsman next`);
  }
  const staged = stageKeys();
  if (staged.length) out.push(`A breakdown is staged and waits for a yes: ${some(staged)}. Look at it with botsman stage-list, then botsman stage-apply ${staged[0]}`);
  const merged = tasks.filter(t => t.status === 'todo' && ctx.merged.has(t.id) && !ctx.states.get(t.id)!.work).map(t => t.id);
  if (merged.length) out.push(`Merged but not marked done: ${some(merged)}. Finish with /botsman done ${merged[0]}`);
  const review = inPhase('review'), progress = inPhase('progress');
  if (review.length) out.push(`Waiting for review: ${some(review)}. Get the pull request reviewed and merged, then /botsman done ${review[0]}`);
  if (progress.length) out.push(`Already started: ${some(progress)}. Whoever holds it goes on with /botsman build ${progress[0]}`);
  for (const [id, held] of holders(ctx, area).slice(0, 3)) {
    const by = tasks.filter(t => t.settles.includes(id) && open(t)).map(t => t.id);
    if (ctx.questions.has(id)) out.push(`${id} has no answer and holds ${held.size} task(s), ask ${ctx.questions.get(id)!.ask || 'the team'}: /botsman answer ${id}`);
    else out.push(`${id} is not decided and holds ${held.size} task(s)${by.length ? `; ${some(by)} settles it` : ''}: /botsman decide ${id}`);
  }
  const stale = tasks.filter(t => (!area || t.area === area) && ctx.states.get(t.id)!.phase === 'waiting' && ctx.states.get(t.id)!.stale.length);
  if (stale.length) out.push(`A decision changed under ${some(stale.map(t => t.id))}: bring ${stale[0].id} in line with ${some(ctx.states.get(stale[0].id)!.stale)}, then set its decisions_synced (botsman show ${stale[0].id})`);
  // Epics with no tasks yet, only those of the first wave: the others are planned after them.
  const waves = epicWaves(ctx);
  const first = [...ctx.epics.values()].filter(e => waves.get(e.id) === 1 && !isLooseEpic(e.id) && !staged.includes(e.id));
  const blank = first.filter(e => epicGaps(e).blank.length);
  const filled = first.filter(e => !blank.includes(e));
  const undiscussed = filled.filter(e => CFG.gates.discuss && !e.discussed), planned = filled.filter(e => !undiscussed.includes(e));
  for (const e of blank.slice(0, 3)) out.push(`${e.id} is not filled in (${epicGaps(e).blank.join(', ')}): write it in ${rel(e.file)}, then /botsman discuss ${e.id}`);
  if (undiscussed.length) out.push(`No tasks yet and not discussed: ${some(undiscussed.map(e => e.id))}. Start with /botsman discuss ${undiscussed[0].id}`);
  if (planned.length) out.push(`Discussed but with no tasks yet: ${some(planned.map(e => e.id))}. Split it with /botsman breakdown ${planned[0].id}`);
  if (CFG.gates.epic_verification) {
    const over = [...ctx.epics.values()].filter(e => { const c = epicCounts(ctx, e); return c.total && c.done === c.total && !e.verified && !isLooseEpic(e.id); }).map(e => e.id);
    if (over.length) out.push(`Every task is done, but the epic is not verified: ${some(over)}. Run /botsman verify ${over[0]}`);
  }
  const loose = intakeData(ctx).criteria.groups.filter(g => !g.epics.length).map(g => `${g.group} ${g.title}`);
  if (loose.length) out.push(`Criteria with no epic: ${some(loose)}. Find their epics with /botsman discover`);
  if (out.length) return out;
  if (inPhase('waiting').length) return [`Every open task waits on another one, and none of those can start: botsman check looks for a circle, botsman show ${inPhase('waiting')[0]} says what it waits on`];
  return ['Nothing is left to do in this plan. New work: /botsman add for one task, /botsman epic add for a new goal, /botsman intake when the requirements grew'];
}

function unknownEpic(ctx: Ctx, id: string | undefined): string {
  const what = id ? `unknown epic ${id}` : 'name an epic';
  if (!ctx.epics.size) return `${what}: there are no epics yet. ${wayOn(ctx)[0]}`;
  return `${what}. The epics are ${[...ctx.epics.keys()].join(', ')} (botsman epic). A new one: /botsman epic add "Title"`;
}
function unknownTask(ctx: Ctx, id: string | undefined): string {
  const what = id ? `unknown task ${id}` : 'name a task, for example ABC-07';
  if (id && ctx.epics.has(id)) return `${what}: ${id} is an epic. Its tasks: botsman epic ${id}`;
  const away = branchOnly(ctx).find(b => b.id === id);
  if (away) return `${what}: it exists only on the branch ${away.ref}, not in this checkout`;
  if (!ctx.tasks.size) return `${what}: there are no tasks yet. ${wayOn(ctx)[0]}`;
  return `${what}. botsman next lists what can be taken, botsman epic <EPIC> the tasks of an epic`;
}

function cmdNext(ctx: Ctx, area?: string, limit = 5) {
  const { ready, inFlight } = rank(ctx, area);
  const way = ready.length ? [] : wayOn(ctx, area);
  const out: string[] = [];
  const near = [...ctx.states].filter(([id, s]) => s.phase === 'waiting' && (!area || ctx.tasks.get(id)!.area === area) && s.blockers.length + s.decisionsOpen.length + s.questionsOpen.length + s.stale.length === 1)
    .sort((a, b) => (ctx.chain.get(b[0])! - ctx.chain.get(a[0])!)).slice(0, limit);
  const top = holders(ctx, area).slice(0, limit);
  const idle = idleClaims(ctx);
  if (JSON_OUT) {
    emit('next', {
      area: area ?? null, work_source: ctx.workSource,
      in_flight: inFlight.map(id => taskJson(ctx, ctx.tasks.get(id)!)),
      ready: ready.map(r => ({ ...taskJson(ctx, ctx.tasks.get(r.id)!), unlocks: r.unlocks, downstream: r.downstream, overlap: r.overlap, reasons: r.reasons })),
      one_step_away: near.map(([id]) => taskJson(ctx, ctx.tasks.get(id)!)),
      holders: top.map(([id, set]) => ({ id, title: ctx.decisions.get(id)?.title ?? ctx.questions.get(id)?.title ?? '', type: ctx.decisions.has(id) ? 'decision' : 'question', holds: [...set].sort() })),
      idle_claims: idle.map(([id]) => id),
      branch_only: branchOnly(ctx),
      way_on: way,
    });
    return;
  }
  out.push(`In flight (${ctx.workSource}): ${inFlight.length ? inFlight.map(id => `${id}${who(ctx.states.get(id)!)}`).join(', ') : 'nothing'}`);
  out.push('');
  if (ready.length) {
    out.push(`Ready${area ? ` (${area})` : ''}: ${ready.length} task(s). Best ${Math.min(limit, ready.length)}:`);
    for (const r of ready.slice(0, limit)) {
      const t = ctx.tasks.get(r.id)!;
      out.push(`  ${r.id}  ${t.title}  [${t.kind}/${t.area}${isSmall(t) ? '/small' : ''}]`);
      out.push(`         ${r.reasons.join(' · ')}`);
      if (t.placeholders.length) out.push(`         🧩 builds with placeholders for ${t.placeholders.join(', ')}`);
    }
  } else {
    out.push(`Nothing is ready${area ? ` in ${area}` : ''}.`);
  }
  if (near.length) {
    out.push('', 'One step from ready:');
    for (const [id, s] of near) out.push(`  ${id}  ${ctx.tasks.get(id)!.title}  — waits on ${flagText(s)}`);
  }
  if (top.length) {
    out.push('', 'Decisions and questions holding the most work:');
    for (const [id, set] of top) out.push('  ' + holderLine(ctx, id, set.size));
  }
  const elsewhere = branchOnly(ctx);
  if (elsewhere.length) {
    out.push('', 'Tasks that exist only on a branch (not in this checkout yet):');
    for (const b of elsewhere) out.push(`  ${b.id}  ${b.ref}:${b.file}`);
  }
  if (idle.length) {
    out.push('', `Idle claims (${CFG.claims.stale_days}+ days without a commit or pull request activity): ask the holder, then take over with /botsman take <TASK> --take-over`);
    for (const [id, s] of idle) out.push('  ' + idleLine(ctx, id, s));
  }
  if (way.length) out.push('', 'What to do now:', ...way.map(w => `  → ${w}`));
  console.log(out.join('\n'));
}

// ---------- show: everything a task needs before work starts ----------

function cmdShow(ctx: Ctx, id: string) {
  const t = mustTask(ctx, id);
  const s = ctx.states.get(id)!;
  const L: string[] = [];
  if (JSON_OUT) {
    const rels0 = relevantDecisions(ctx, id); const applied0 = appliedIds(t); const p0 = planOf(t);
    emit('show', {
      task: taskJson(ctx, t),
      dependents: ctx.deps.get(id) ?? [], downstream: [...downstream(id, ctx.tasks, ctx.deps)].sort(),
      decisions: rels0.map(r => ({ id: r.id, tier: r.tier, why: r.why, status: ctx.decisions.get(r.id)?.status ?? null, answered: applied0.has(r.id) })),
      plan: { file: rel(p0.file), exists: p0.exists, steps: p0.steps.length, files: p0.files, rulings: p0.rulings.length },
      criteria: t.criteria, refs: t.refs,
    });
    return;
  }
  L.push(`${t.id} · ${t.title}`);
  L.push(`file: ${rel(t.file)}`);
  L.push(`state: ${PHASE_LABEL[s.phase]}${s.flags.length ? '  ' + flagText(s) : ''}${s.work ? `  (${claimOf(s)}${s.idleDays !== undefined ? `, last activity ${s.idleDays} day(s) ago${s.idle ? ' — idle' : ''}` : ''})` : ''}`);
  L.push(`lane: ${laneText(t)}`);
  if (s.work && statusOnBranch(ctx, id) === 'done' && t.status !== 'done') L.push(`on its branch ${s.work.branch} the task is already done: it waits for the merge`);
  L.push(`chain behind it: ${ctx.chain.get(id)} · downstream: ${downstream(id, ctx.tasks, ctx.deps).size} · dependents: ${(ctx.deps.get(id) ?? []).join(', ') || '—'}`);
  const rels = relevantDecisions(ctx, id);
  const applied = appliedIds(t);
  const missing = new Set(coverageMissing(ctx, t));
  const line = (r: Rel) => { const d = ctx.decisions.get(r.id); return `  ${applied.has(r.id) ? '✓' : missing.has(r.id) ? '·' : r.tier === 'must' ? '○' : ' '} ${r.id}  ${d?.title ?? '?'}  [${d?.status ?? 'unknown'}]  — ${r.why}`; };
  L.push('', `Must apply (✓ answered in "Decisions applied" · to answer by the end of take ○ not decided yet)${missing.size ? `: ${missing.size} to answer` : ''}:`);
  const must = rels.filter(r => r.tier === 'must');
  L.push(...(must.length ? must.map(line) : ['  —']));
  const maybe = rels.filter(r => r.tier === 'maybe');
  if (maybe.length) { L.push('', `Also in scope through ${[...new Set(maybe.flatMap(r => r.why.match(/scope (.*)$/)?.[1].split(', ') ?? []))].join(', ')} (read if the task touches it):`); L.push(...maybe.map(line)); }
  const gen = rels.filter(r => r.tier === 'general');
  if (gen.length) L.push('', `General rules (scope all): ${gen.map(r => r.id).join(', ')}`);
  const qs = [...ctx.questions.values()].filter(q => q.blocks.includes(id) || t.questions.includes(q.id));
  if (qs.length) { L.push('', 'Questions:'); for (const q of qs) L.push(`  ${q.id}  ${q.title}  [${q.status}]  ${rel(q.file)}`); }
  if (t.produces.length || t.consumes.length) {
    L.push('');
    if (t.produces.length) L.push(`Produces: ${t.produces.join(', ')}`);
    for (const a of t.consumes) {
      const by = [...ctx.tasks.values()].filter(x => x.id !== t.id && x.status !== 'dropped' && x.produces.includes(a));
      L.push(`Consumes ${a}: ${by.length ? by.map(x => `${x.id} (${PHASE_LABEL[ctx.states.get(x.id)!.phase]})`).join(', ') : 'no producer yet'}`);
    }
  }
  if (needsPlan(t) || planOf(t).exists) {
    const p = planOf(t);
    L.push('', `Plan: ${rel(p.file)} ${p.exists ? `(${p.steps.length} steps, ${p.files.length} files, ${p.rulings.length} rulings)` : '(not written yet)'}`);
  }
  L.push('');
  if (t.settles.length) L.push(`Settles: ${t.settles.join(', ')}`);
  L.push(`Criteria (${REQ}): ${t.criteria.join(', ') || '—'}`);
  for (const p of t.criteria) { const c = ctx.criteria.get(p); if (c) L.push(`  ${p}  ${c.text}`); }
  L.push(`Refs: ${t.refs.join(' · ') || '—'}`);
  console.log(L.join('\n'));
}

// ---------- affected: what a decision touches ----------

function cmdAffected(ctx: Ctx, id: string) {
  const d = ctx.decisions.get(id);
  if (!d) { console.error(`unknown decision ${id}`); process.exit(1); }
  const rows: string[] = [];
  const children = [...ctx.decisions.values()].filter(x => x.parent === id).map(x => x.id);
  rows.push(`${d.id} · ${d.title} [${d.status}]${children.length ? '  sub-decisions: ' + children.join(', ') : ''}`);
  const by = (pred: (t: Task) => boolean) => [...ctx.tasks.values()].filter(pred);
  const show = (label: string, ts: Task[]) => { rows.push(`${label}: ${ts.length ? '' : '—'}`); for (const t of ts) rows.push(`  ${t.id}  ${t.title}  [${PHASE_LABEL[ctx.states.get(t.id)!.phase]}]`); };
  show('settled by (decision and spike tasks)', by(t => t.settles.includes(id)));
  show('waits_on (unblocks when decided)', by(t => t.waitsOn.includes(id)));
  show('placeholders (values to fill)', by(t => t.placeholders.includes(id)));
  show('decisions (re-check if changed; done tasks get a follow-up task)', by(t => t.decisions.includes(id)));
  const linked = (t: Task) => t.waitsOn.includes(id) || t.placeholders.includes(id) || t.decisions.includes(id) || t.settles.includes(id);
  // Same tiers as `show`, read from the decision's side (the decision need not be decided yet).
  const broad = new Set(CFG.scope.broad);
  const tierOf = (t: Task): Tier | null => {
    const writes = t.touches.filter(m => !m.endsWith(':read'));
    if (d.scope.some(s => writes.includes(s) && !broad.has(s))) return 'must';
    if (d.scope.some(s => t.touches.map(m => m.replace(/:read$/, '')).includes(s))) return 'maybe';
    if (d.scope.includes('all')) return 'general';
    return null;
  };
  show(`same modules (${d.scope.join(', ') || 'no scope'}), not linked yet — review each`, by(t => !linked(t) && tierOf(t) === 'must'));
  const soft = by(t => !linked(t) && tierOf(t) === 'maybe');
  if (soft.length) rows.push(`through broad or read-only modules: ${soft.map(t => t.id).join(', ')}`);
  if (d.scope.includes('all')) rows.push('scope all: a general rule for every task');
  console.log(rows.join('\n'));
}

// ---------- epic: overview and detail ----------

function epicCounts(ctx: Ctx, e: Epic) {
  const ts = [...ctx.tasks.values()].filter(t => t.epic === e.id && t.status !== 'dropped');
  const c = (p: State['phase']) => ts.filter(t => ctx.states.get(t.id)!.phase === p).length;
  return { ts, total: ts.length, done: c('done'), ready: c('ready'), flight: c('progress') + c('review'), waiting: c('waiting') };
}

function cmdEpic(ctx: Ctx, id?: string) {
  const L: string[] = [];
  if (JSON_OUT) {
    const wv0 = epicWaves(ctx);
    const one = (e: Epic) => { const c = epicCounts(ctx, e); return { id: e.id, title: e.title, prefix: e.prefix, file: rel(e.file), depends_on: e.dependsOn, modules: e.modules, discussed: e.discussed, verified: e.verified, breakdown_wave: wv0.get(e.id) ?? 0, counts: { total: c.total, done: c.done, ready: c.ready, in_flight: c.flight, waiting: c.waiting }, tasks: c.ts.map(t => t.id) }; };
    if (id && !ctx.epics.has(id)) { console.error(unknownEpic(ctx, id)); process.exit(1); }
    emit('epic', id ? { epic: one(ctx.epics.get(id)!), tasks: one(ctx.epics.get(id)!).tasks.map(t => taskJson(ctx, ctx.tasks.get(t)!)) } : { epics: [...ctx.epics.values()].map(one) });
    return;
  }
  if (!id) {
    if (!ctx.epics.size) { console.log(`No epics yet. ${wayOn(ctx)[0]}`); return; }
    const wv = epicWaves(ctx);
    L.push('Epic   Tasks (done/all)  Ready  In flight  Waiting  Discussed   Verified    Title');
    for (const e of ctx.epics.values()) {
      const c = epicCounts(ctx, e);
      L.push(`${e.id.padEnd(6)} ${(c.total ? `${c.done}/${c.total}` : `— wave ${wv.get(e.id)}`).padEnd(17)} ${String(c.ready).padEnd(6)} ${String(c.flight).padEnd(10)} ${String(c.waiting).padEnd(8)} ${(e.discussed ?? '—').padEnd(11)} ${(e.verified ?? '—').padEnd(11)} ${e.title}`);
    }
    const pending = [...wv].filter(([, w]) => w > 0);
    if (pending.length) {
      L.push('', 'Breakdown waves (an epic is planned after the epics it depends on, so its tasks can link to theirs):');
      const max = Math.max(...pending.map(([, w]) => w));
      for (let w = 1; w <= max; w++) {
        const ids = pending.filter(([, x]) => x === w).map(([e]) => e);
        L.push(`  wave ${w}: ${ids.map(e => `${e}${ctx.epics.get(e)!.discussed ? '' : ' (discuss first)'}`).join(', ')}`);
      }
    }
    console.log(L.join('\n'));
    return;
  }
  const e = ctx.epics.get(id);
  if (!e) { console.error(unknownEpic(ctx, id)); process.exit(1); }
  const c = epicCounts(ctx, e);
  L.push(`${e.id} · ${e.title}  (${rel(e.file)})`);
  L.push(`prefix ${e.prefix} · modules ${e.modules.join(', ') || '—'} · depends on ${e.dependsOn.join(', ') || '—'} · ${REQ} groups ${e.groups.join(', ') || '—'}`);
  L.push(`discussed: ${e.discussed ?? 'no'} · verified: ${e.verified ?? 'no'} · tasks ${c.done}/${c.total} done, ${c.ready} ready, ${c.flight} in flight, ${c.waiting} waiting`);
  if (c.ts.length) {
    L.push('', 'Tasks:');
    for (const t of c.ts) { const s = ctx.states.get(t.id)!; L.push(`  ${t.id}  ${PHASE_LABEL[s.phase].padEnd(14)} ${t.title}${s.flags.length ? '  ' + flagText(s) : ''}`); }
  }
  const exit = section(e.body, 'Exit criteria');
  if (exit) { L.push('', 'Exit criteria:'); L.push(...exit.split('\n').filter(l => l.trim()).map(l => '  ' + l)); }
  const cov = coverage(ctx);
  const crit = [...ctx.criteria.values()].filter(cr => e.groups.includes(cr.group));
  if (crit.length) {
    const gaps = crit.filter(cr => !cov.get(cr.id)!.length);
    L.push('', `${REQ} criteria of its groups: ${crit.length - gaps.length}/${crit.length} traced by an AC.`);
    if (gaps.length) L.push(`  not traced: ${gaps.map(g => g.id).join(', ')}`);
  }
  const broad = new Set(CFG.scope.broad);
  const openDec = [...ctx.decisions.values()].filter(d => ['open', 'proposed'].includes(d.status) && d.scope.some(s => e.modules.includes(s) && !broad.has(s)));
  openDec.sort((x, y) => x.id.localeCompare(y.id, 'en', { numeric: true }));
  if (openDec.length) { L.push('', 'Open or proposed decisions in its modules:'); for (const d of openDec) L.push(`  ${d.id}  ${d.title}  [${d.status}]`); }
  const report = join(e.dir, 'VERIFICATION.md');
  L.push('', existsSync(report) ? `Verification report: ${rel(report)}` : c.total && c.done === c.total ? `Every task is done: run /botsman verify ${e.id}.` : 'Not ready for verification: tasks are still open.');
  console.log(L.join('\n'));
}

// ---------- gates: breakdown, take, plan, done ----------

type GateLine = { level: 'ok' | 'fail' | 'warn'; msg: string };

function gate(ctx: Ctx, stage: string, id: string): GateLine[] {
  const out: GateLine[] = [];
  const ok = (m: string) => out.push({ level: 'ok', msg: m });
  const fail = (m: string) => out.push({ level: 'fail', msg: m });
  const note = (m: string) => out.push({ level: 'warn', msg: m });
  const off = (g: string) => note(`${g} gate is off in .botsman/config.json`);

  if (stage === 'breakdown') {
    const e = ctx.epics.get(id);
    if (!e) { fail(unknownEpic(ctx, id)); return out; }
    const existing = [...ctx.tasks.values()].filter(t => t.epic === id).length;
    const gaps = epicGaps(e);
    if (!isLooseEpic(e.id)) {
      if (gaps.blank.length) (existing ? note : fail)(`not filled in: ${gaps.blank.join(', ')} in ${rel(e.file)}. A planner would have to guess: write it with the person first`);
      if (gaps.missing.length) note(`no section ${gaps.missing.map(x => `"## ${x}"`).join(', ')} in ${rel(e.file)}: make sure the epic says it somewhere`);
      if (!ctx.criteria.size) note(`no requirement criteria in ${cleanPath(CFG.paths.criteria)}: the AC can trace only to decisions or to "own". /botsman intake writes them`);
    }
    if (!CFG.gates.discuss) off('discuss');
    else if (isLooseEpic(e.id)) note('tasks are added to this epic one at a time: it needs no discussion');
    else if (!e.discussed) fail(`not discussed: run /botsman discuss ${id} first (gray areas answered, then "discussed: <date>" in EPIC.md)`);
    else ok(`discussed on ${e.discussed}`);
    const notBroken = e.dependsOn.filter(d => ![...ctx.tasks.values()].some(t => t.epic === d));
    if (notBroken.length) note(`depends on ${notBroken.join(', ')}: no tasks there yet, so consumes and blocked_by cannot point at them (plan this epic in a later wave, or link later)`);
    else ok('every epic it depends on has tasks');
    if (existing) note(`${existing} task(s) already exist: breakdown adds to them, never renumbers`);
    return out;
  }

  const t = ctx.tasks.get(id);
  if (!['take', 'plan', 'done'].includes(stage)) { fail(`unknown gate "${stage}": use breakdown, take, plan or done`); return out; }
  if (!t) { fail(unknownTask(ctx, id)); return out; }
  const s = ctx.states.get(id)!;
  check(ctx);
  const mine = problems.filter(p => p.where === rel(t.file));
  for (const p of mine) (p.level === 'error' ? fail : note)(p.msg);

  if (stage === 'take') {
    if (s.phase === 'ready') ok('ready');
    else if (s.phase === 'progress' || s.phase === 'review') {
      if (taskOfBranch(currentBranch()) === id) { ok(`claimed on this branch (${s.work?.branch})`); if (s.flags.length) fail(`not ready: ${flagText(s)}`); }
      else {
        const where = `${s.work?.pr ? 'PR #' + s.work.pr : s.work?.branch}${who(s)}`;
        const age = s.idleDays === undefined ? '' : `, no activity for ${s.idleDays} day(s)`;
        if (args.includes('--take-over')) {
          note(`taking over from ${where}${age}${s.idle ? '' : ` — under the limit of ${CFG.claims.stale_days} day(s) (config claims.stale_days): make sure the holder agreed`}. Continue on the branch ${s.work?.branch}; do not start a second one.`);
          if (s.flags.length) fail(`not ready: ${flagText(s)}`);
        } else fail(`already in flight: ${where}${age}${s.idle ? `. The claim is idle: once the holder agrees, run "botsman gate take ${id} --take-over"` : ''}`);
      }
    } else fail(`${PHASE_LABEL[s.phase]}: ${flagText(s) || 'not open'}`);
    if (!t.touches.length) fail('touches is empty');
    if (needsSource(t) && !t.refs.length && !t.criteria.length) fail('no refs and no criteria');
    if (t.ac.some(a => !a.struck && (!a.trace.length || !a.verify.length))) fail('an AC has no trace or no verify method');
    const { inFlight } = rank(ctx);
    const busy = inFlight.filter(o => o !== id && ctx.tasks.get(o)!.touches.some(m => !m.endsWith(':read') && t.touches.includes(m)));
    if (busy.length) note(`shares modules with ${busy.map(b => `${b}${who(ctx.states.get(b)!)}`).join(', ')}: after the plan, run "botsman conflicts ${id}"`);
    const miss = coverageMissing(ctx, t);
    if (miss.length) note(`"Decisions applied" does not answer ${miss.join(', ')} yet: do it in take step 3`);
    else ok('every must-apply decision is answered');
    return out;
  }

  if (stage === 'plan') {
    if (CFG.gates.decision_coverage) {
      const miss = coverageMissing(ctx, t);
      miss.length ? fail(`"Decisions applied" does not answer ${miss.join(', ')}`) : ok('every must-apply decision is answered');
    } else off('decision coverage');
    if (!needsPlan(t)) { note(isSmall(t) && CFG.plan_kinds.includes(t.kind) ? `size small needs no plan (config small.plan); at least ${minReviews(t)} review round(s) in a build` : `kind ${t.kind} needs no plan`); return out; }
    if (!CFG.gates.plan) { off('plan'); return out; }
    const pp = planProblems(t);
    for (const m of pp.errors) fail(m);
    for (const m of pp.warns) note(m);
    if (!pp.errors.length) ok(`plan covers every AC (${planOf(t).steps.length} steps, ${planOf(t).files.length} files)`);
    const ap = approvalOf(t);
    if (ap.current) ok(`${ap.last!.by} approved this version of the plan on ${ap.last!.at}`);
    else if (ap.last) note(approvalGone(t));
    const c = conflictsFor(ctx, id);
    if (c.length) for (const x of c) note(`files shared with ${x.other}${who(ctx.states.get(x.other)!)}: ${x.files.join(', ')}`);
    else ok('no file overlap with work in flight');
    return out;
  }

  if (stage === 'done') {
    if (s.stale.length) fail(`stale: ${s.stale.join(', ')} changed; re-check the task`);
    if (CFG.gates.evidence) {
      const ev = evidenceProblems(t);
      for (const m of ev.errors) fail(m);
      for (const m of ev.warns) note(m);
      if (!ev.errors.length) ok('every AC has evidence for its verify method');
    } else off('evidence');
    if (CFG.gates.decision_coverage) { const miss = coverageMissing(ctx, t); miss.length ? fail(`"Decisions applied" does not answer ${miss.join(', ')}`) : ok('decision coverage'); }
    if (CFG.gates.plan && needsPlan(t)) { const pp = planProblems(t); for (const m of pp.errors) fail(m); if (!pp.errors.length) ok('plan covers every AC'); }
    if (CFG.gates.rulings) {
      const u = unpromoted(t, ctx.decisions);
      u.length ? fail(`architectural rulings not promoted to a decision: ${u.map(r => 'R' + r.n).join(', ')}`) : ok('no unpromoted architectural rulings');
    }
    const reg = lastRun(id);
    if (reg && isOpen(reg)) (reg.adoption ? fail : note)(reg.adoption ? `adopting ${reg.adoption.candidate.toUpperCase()} of regatta ${reg.run} is not finished: run "botsman regatta adopt ${id} ${reg.run}/${reg.adoption.candidate.toUpperCase()}" again` : `regatta ${reg.run} is still open (${reg.status}): adopt a candidate or cancel it`);
    if (t.contract === 'pending') note('contract is pending: set "contract: merged" once the contract is on the base branch');
    return out;
  }
  return out;
}

function cmdGate(ctx: Ctx, stage: string, id: string): number {
  const lines = gate(ctx, stage, id);
  const seen = new Set<string>();
  if (JSON_OUT) {
    const uniq = lines.filter(l => { const k = l.level + l.msg; if (seen.has(k)) return false; seen.add(k); return true; });
    emit('gate', { stage, id, pass: !lines.some(l => l.level === 'fail'), lines: uniq });
    return lines.some(l => l.level === 'fail') ? 1 : 0;
  }
  for (const l of lines) {
    const k = l.level + l.msg; if (seen.has(k)) continue; seen.add(k);
    console.log(`${l.level === 'ok' ? '✓' : l.level === 'fail' ? '✖' : '⚠'} ${l.msg}`);
  }
  const failed = lines.some(l => l.level === 'fail');
  console.log(`\ngate ${stage}${id ? ' ' + id : ''}: ${failed ? 'FAIL' : 'PASS'}`);
  return failed ? 1 : 0;
}

// ---------- conflicts: files that two pieces of work change ----------

function filesOf(ctx: Ctx, id: string, local: boolean): { files: Set<string>; from: string[] } {
  const t = ctx.tasks.get(id)!;
  const w = ctx.states.get(id)?.work;
  const files = new Set<string>(); const from: string[] = [];
  const addAll = (xs: string[], src: string) => { if (xs.length) { xs.forEach(x => files.add(x)); from.push(src); } };
  if (local && planOf(t).exists) addAll(planOf(t).files, 'plan');
  if (w?.branch) {
    const ref = resolveRef(w.branch);
    if (ref) {
      const txt = git(['show', `${ref}:${rel(planPath(t))}`]);
      if (txt) { try { addAll(parsePlan(txt, planPath(t)).files, `plan on ${ref}`); } catch { /* bad plan on branch */ } }
      const diff = git(['diff', '--name-only', `${baseRef()}...${ref}`]);
      if (diff) addAll(diff.split('\n').filter(Boolean), `diff of ${ref}`);
    }
  }
  if (w?.pr) {
    const out = gh(['pr', 'view', String(w.pr), '--json', 'files']);
    if (out) { try { addAll(JSON.parse(out).files.map((f: any) => f.path), `PR #${w.pr}`); } catch { /* ignore */ } }
  }
  // The task's own delivery files are never a conflict.
  for (const f of [...files]) if (f.startsWith(DELIVERY_REL + '/')) files.delete(f);
  return { files, from };
}
const overlaps = (a: Set<string>, b: Set<string>): string[] => {
  const out = new Set<string>();
  for (const x of a) for (const y of b) {
    if (x === y || (x.endsWith('/') && y.startsWith(x)) || (y.endsWith('/') && x.startsWith(y))) out.add(x.length >= y.length ? x : y);
  }
  return [...out].sort();
};
function conflictsFor(ctx: Ctx, id: string): { other: string; files: string[] }[] {
  const mine = filesOf(ctx, id, true).files;
  if (!mine.size) return [];
  const { inFlight } = rank(ctx);
  return inFlight.filter(o => o !== id).map(o => ({ other: o, files: overlaps(mine, filesOf(ctx, o, false).files) })).filter(x => x.files.length);
}

function cmdConflicts(ctx: Ctx, id?: string) {
  const target = id ?? taskOfBranch(currentBranch());
  const { inFlight } = rank(ctx);
  const L: string[] = [];
  if (JSON_OUT) {
    if (target) mustTask(ctx, target);
    const fs0 = new Map(inFlight.map(i => [i, filesOf(ctx, i, false)]));
    const pairs: { a: string; b: string; files: string[]; modules: string[] }[] = [];
    const mods = (a: string, b: string) => ctx.tasks.get(a)!.touches.filter(m => !m.endsWith(':read') && ctx.tasks.get(b)!.touches.includes(m));
    if (target) { const mine = filesOf(ctx, target, true); for (const o of inFlight.filter(x => x !== target)) { const files = overlaps(mine.files, fs0.get(o)!.files); const m = mods(o, target); if (files.length || m.length) pairs.push({ a: target, b: o, files, modules: m }); } }
    else for (let i = 0; i < inFlight.length; i++) for (let j = i + 1; j < inFlight.length; j++) { const files = overlaps(fs0.get(inFlight[i])!.files, fs0.get(inFlight[j])!.files); if (files.length) pairs.push({ a: inFlight[i], b: inFlight[j], files, modules: mods(inFlight[i], inFlight[j]) }); }
    emit('conflicts', { task: target ?? null, in_flight: inFlight, files: target ? [...filesOf(ctx, target, true).files].sort() : null, overlaps: pairs });
    return;
  }
  if (target) {
    mustTask(ctx, target);
    const mine = filesOf(ctx, target, true);
    L.push(`${target}: ${mine.files.size} file(s) from ${mine.from.join(', ') || 'nothing (write the plan, with its files list)'}`);
    let any = false;
    for (const o of inFlight.filter(x => x !== target)) {
      const theirs = filesOf(ctx, o, false);
      const hit = overlaps(mine.files, theirs.files);
      const mods = ctx.tasks.get(o)!.touches.filter(m => !m.endsWith(':read') && ctx.tasks.get(target)!.touches.includes(m));
      if (hit.length || mods.length) {
        any = true;
        L.push(`  ⚠ ${o}${who(ctx.states.get(o)!)} (${theirs.from.join(', ') || 'no files known'})`);
        if (hit.length) L.push(`      same files: ${hit.join(', ')}`);
        if (mods.length) L.push(`      same modules: ${mods.join(', ')}`);
      }
    }
    if (!any) L.push(`  no overlap with ${inFlight.length} task(s) in flight`);
  } else {
    L.push(`In flight: ${inFlight.join(', ') || 'nothing'}`);
    const fs = new Map(inFlight.map(i => [i, filesOf(ctx, i, false).files]));
    let any = false;
    for (let i = 0; i < inFlight.length; i++) for (let j = i + 1; j < inFlight.length; j++) {
      const hit = overlaps(fs.get(inFlight[i])!, fs.get(inFlight[j])!);
      if (hit.length) { any = true; L.push(`  ⚠ ${inFlight[i]} × ${inFlight[j]}: ${hit.join(', ')}`); }
    }
    if (!any) L.push('  no two tasks change the same files');
  }
  console.log(L.join('\n'));
}

// ---------- architecture refs: pull the cited section ----------

function refSection(ref: string, maxLines = 120): { file: string; heading: string; text: string } | null {
  const m = ref.match(REF_RE);
  if (!m) return null;
  const [, prefix, number] = m; const title = m[m.length - 1];
  const f = existsSync(ARCH_DIR) ? readdirSync(ARCH_DIR).find(n => n.startsWith(prefix + '-') || n === prefix + '.md') : undefined;
  if (!f) return null;
  const file = join(ARCH_DIR, f);
  const lines = readFileSync(file, 'utf8').split('\n');
  let i = -1;
  if (title) i = lines.findIndex(l => /^#{2,4}\s/.test(l) && l.toLowerCase().includes(title.toLowerCase()));
  if (i < 0 && number) i = lines.findIndex(l => new RegExp(`^#{2,4}\\s+${escRe(number)}[.\\s]`).test(l));
  if (i < 0) return null;
  const level = lines[i].match(/^#+/)![0].length;
  let j = i + 1;
  while (j < lines.length && !(lines[j].match(/^#+(?=\s)/) && lines[j].match(/^#+/)![0].length <= level)) j++;
  let body = lines.slice(i + 1, j);
  const cut = body.length > maxLines;
  if (cut) body = body.slice(0, maxLines);
  return { file, heading: lines[i].replace(/^#+\s*/, ''), text: body.join('\n').trim() + (cut ? `\n\n… cut at ${maxLines} lines: read the rest in ${rel(file)}` : '') };
}

function decisionText(d: Decision): string {
  const { body } = parseDoc(readFileSync(d.file, 'utf8'));
  const dec = section(body, 'Decision') ?? '';
  const cons = (section(body, 'Consequences') ?? '').split('\n').filter(l => /^- \*\*C\d+\*\*/.test(l)).join('\n');
  return [dec, cons].filter(Boolean).join('\n\n');
}

// ---------- brief: what an agent needs, in one file ----------

// The project's wording rules (config language), for the implementer and the reviewer.
function languageRules(): string[] {
  const { title, forbidden, preferred } = CFG.language;
  if (!forbidden.length && !preferred.length) return [];
  const o = [`## ${title}`, ''];
  if (preferred.length) o.push(`Use in copy, code and names: ${preferred.join(', ')}.`);
  if (forbidden.length) o.push(`Copy, code and names never say: ${forbidden.join(', ')}.`);
  o.push('');
  return o;
}

function briefTask(ctx: Ctx, t: Task): string {
  const s = ctx.states.get(t.id)!;
  const o: string[] = [];
  o.push(`# Brief · ${t.id} · ${t.title}`, '');
  o.push(`Generated by \`botsman brief ${t.id}\` on ${nowStamp()} UTC. Regenerate it instead of editing it. Everything below links to the files that own it: when this brief and a file disagree, the file wins.`, '');
  o.push(`- State: ${PHASE_LABEL[s.phase]}${s.flags.length ? ' ' + flagText(s) : ''}`);
  o.push(`- Task file: \`${rel(t.file)}\``);
  o.push(`- Lane: ${laneText(t)}`);
  if (needsPlan(t) || planOf(t).exists) o.push(`- Plan: \`${rel(planPath(t))}\`${planOf(t).exists ? '' : ' (not written yet)'}`);
  o.push(`- Base branch: \`${CFG.git.base}\`. Branch: \`${BRANCH}${t.id}-…\``, '');
  o.push('## The task', '');
  o.push(t.body.replace(/\n## Log[\s\S]*$/, '').trim(), '');
  const rels = relevantDecisions(ctx, t.id);
  o.push('## Decisions you must apply', '');
  o.push(`Apply decided rules only. Keep decision references in the task and plan. Follow the project instructions in ${rulesFiles()} for code style. If a rule looks wrong for this task, stop and report it.`, '');
  for (const r of rels.filter(x => x.tier === 'must')) {
    const d = ctx.decisions.get(r.id);
    if (!d) continue;
    o.push(`### ${d.id} · ${d.title} [${d.status}]`, '', `Why it is here: ${r.why}. File: \`${rel(d.file)}\``, '');
    if (d.status === 'decided') o.push(decisionText(d), '');
    else o.push(`Not decided. ${t.placeholders.includes(d.id) ? 'Build with marked placeholder config for it.' : 'Do not build what it would decide.'}`, '');
  }
  const maybe = rels.filter(x => x.tier === 'maybe');
  if (maybe.length) { o.push('## Also in scope (read the file if your change touches it)', ''); for (const r of maybe) o.push(`- **${r.id}** ${ctx.decisions.get(r.id)?.title} — ${r.why} — \`${rel(ctx.decisions.get(r.id)!.file)}\``); o.push(''); }
  const gen = rels.filter(x => x.tier === 'general');
  if (gen.length) { o.push('## General rules (scope all)', ''); for (const r of gen) o.push(`- **${r.id}** ${ctx.decisions.get(r.id)?.title}`); o.push(''); }
  const up = t.blockedBy.map(b => ctx.tasks.get(b.id)).filter(Boolean) as Task[];
  if (up.length || t.consumes.length) {
    o.push('## What you build on', '');
    for (const u of up) o.push(`- **${u.id}** ${u.title} [${PHASE_LABEL[ctx.states.get(u.id)!.phase]}]${u.produces.length ? ' — produces ' + u.produces.join(', ') : ''} — \`${rel(u.file)}\``);
    for (const a of t.consumes) {
      const by = [...ctx.tasks.values()].filter(x => x.id !== t.id && x.produces.includes(a));
      o.push(`- consumes \`${a}\` from ${by.map(x => x.id).join(', ') || 'nobody yet'}`);
    }
    o.push('');
  }
  if (t.produces.length) o.push('## What you must produce', '', ...t.produces.map(p => `- \`${p}\`: other tasks consume it, so its name and shape are a contract`), '');
  if (t.criteria.length) {
    o.push(`## Criteria (${REQ})`, '');
    for (const p of t.criteria) o.push(`- **${p}** ${ctx.criteria.get(p)?.text ?? `(not in ${CFG.paths.criteria})`}`);
    o.push('');
  }
  if (t.refs.length) {
    o.push('## Architecture sections it builds', '');
    for (const r of t.refs) {
      const sec = refSection(r);
      if (!sec) { o.push(`### ${r}`, '', `_Could not locate the section; read it in ${CFG.paths.architecture}._`, ''); continue; }
      o.push(`### ${r} — ${rel(sec.file)} › ${sec.heading}`, '', sec.text, '');
    }
  }
  const qs = [...ctx.questions.values()].filter(q => q.blocks.includes(t.id) || t.questions.includes(q.id));
  if (qs.length) {
    o.push('## Questions', '');
    for (const q of qs) {
      const ans = section(parseDoc(readFileSync(q.file, 'utf8')).body, 'Answer');
      o.push(`- **${q.id}** ${q.title} [${q.status}]${ans ? ' — ' + ans.replace(/\n+/g, ' ') : ''}`);
    }
    o.push('');
  }
  o.push(...languageRules());
  const p = planOf(t);
  if (p.exists && p.ledger.length) o.push('## Ledger so far', '', ...p.ledger, '');
  return o.join('\n');
}

function briefEpic(ctx: Ctx, e: Epic): string {
  const o: string[] = [];
  const dirName = basename(e.dir);
  const stageRoot = join('.botsman', 'staging', e.id);
  o.push(`# Planner brief · ${e.id} · ${e.title}`, '');
  const decEpic = CFG.ids.decision_epic ? ctx.epics.get(CFG.ids.decision_epic) : undefined;
  o.push(`Generated by \`botsman brief ${e.id}\` on ${nowStamp()} UTC. Rules: \`${skillDir()}/references/breakdown.md\` and \`${DELIVERY_REL}/README.md\`.`, '');
  o.push('## Where to write', '');
  o.push(`- New task files: \`${stageRoot}/${DELIVERY_REL}/epics/${dirName}/<ID>-<slug>.md\``);
  if (decEpic) o.push(`- New decision and spike tasks (${decEpic.id}): \`${stageRoot}/${DELIVERY_REL}/epics/${basename(decEpic.dir)}/\``);
  o.push(`- New questions: \`${stageRoot}/${DELIVERY_REL}/questions/\`. New decisions: \`${stageRoot}/${DECISIONS_REL}/${NEW_DEC_KIND}/\``);
  const shared = [decEpic?.prefix, Q_PREFIX, NEW_DEC].filter(Boolean);
  o.push(`- Task IDs: this epic owns the prefix ${e.prefix}; the next free one is ${nextIds(e.prefix, 1)[0]}. For shared IDs (${shared.join(', ')}), reserve first: \`${RUN} reserve ${shared[0]} 1 --for ${e.id}\`. Never pick a number by hand.`);
  o.push('- Never edit a file outside the staging folder. Edits to existing tasks in other epics go in your report as proposed changes.');
  o.push(`- Check your work with \`${RUN} check --staging ${e.id}\` until it has no errors.`, '');
  o.push('## The epic (with its discussion)', '', e.body.trim(), '');
  const crit = [...ctx.criteria.values()].filter(c => e.groups.includes(c.group));
  if (crit.length) {
    o.push(`## Criteria to trace (${REQ})`, '', 'Each must end up in at least one AC trace.', '');
    for (const c of crit) o.push(`- **${c.id}** (group ${c.group} ${c.groupTitle}) ${c.text}`);
    o.push('');
  }
  const broad = new Set(CFG.scope.broad);
  const mods = new Set(e.modules);
  const decs = [...ctx.decisions.values()].filter(d => d.scope.some(s => mods.has(s)) && d.status !== 'superseded' && d.status !== 'rejected');
  o.push('## Decisions in its modules', '');
  for (const d of decs.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))) {
    const specific = d.scope.some(s => mods.has(s) && !broad.has(s));
    o.push(`- **${d.id}** [${d.status}${specific ? '' : ', broad scope'}] ${d.title} — scope ${d.scope.join(', ')} — \`${rel(d.file)}\``);
  }
  o.push('', `Open and proposed ones go in \`waits_on\` (or \`placeholders\` when only a parameter). Decided ones go in \`decisions\`. Scope \`all\`: ${[...ctx.decisions.values()].filter(d => d.scope.includes('all') && d.status === 'decided').map(d => d.id).join(', ')}.`, '');
  const art = [...ctx.tasks.values()].filter(t => t.status !== 'dropped' && t.produces.length);
  o.push('## Artifacts other tasks already produce (consume them, and add the producer to blocked_by)', '');
  o.push(...(art.length ? art.map(t => `- ${t.id} (${t.epic}): ${t.produces.join(', ')}`) : ['- none recorded yet']), '');
  o.push('## Tasks in the epics it depends on', '');
  for (const d of e.dependsOn) {
    const ts = [...ctx.tasks.values()].filter(t => t.epic === d && t.status !== 'dropped');
    o.push(`### ${d} · ${ctx.epics.get(d)?.title ?? '?'}`, '');
    o.push(...(ts.length ? ts.map(t => `- **${t.id}** ${t.title} [${t.kind}/${t.area}] touches ${t.touches.join(', ') || '—'}${t.contract ? ' · contract ' + t.contract : ''}`) : ['- not broken down yet']), '');
  }
  const ownTasks = [...ctx.tasks.values()].filter(t => t.epic === e.id);
  if (ownTasks.length) {
    o.push('## Tasks this epic already has', '', 'They stay as they are: never renumber, rewrite or re-cut them. Write only new tasks, and link to these where the work depends on them. A change you want in one of them goes in your report as a proposed edit.', '');
    for (const t of ownTasks) {
      const st = ctx.states.get(t.id);
      o.push(`- **${t.id}** ${t.title} [${t.kind}/${t.area}, ${t.status === 'todo' && st ? PHASE_LABEL[st.phase] : t.status}] touches ${t.touches.join(', ') || '—'}${t.produces.length ? ' · produces ' + t.produces.join(', ') : ''}${t.criteria.length ? ' · criteria ' + t.criteria.join(', ') : ''}`);
    }
    o.push('');
    if (crit.length) {
      const cov = coverage(ctx);
      const gaps = crit.filter(c => !(cov.get(c.id) ?? []).length);
      o.push('## Criteria no task traces yet', '', ...(gaps.length ? gaps.map(c => `- **${c.id}** ${c.text}`) : ['- none: every criterion of the epic is traced. New tasks come from what the person asked to add.']), '');
    }
  }
  return o.join('\n');
}

// ---------- review pack ----------

function cmdReviewPack(ctx: Ctx, t: Task): string {
  const o: string[] = [];
  const base = baseRef();
  o.push(`# Review pack · ${t.id} · ${t.title}`, '');
  o.push(`Generated by \`botsman review-pack ${t.id}\` on ${nowStamp()} UTC against \`${base}\`. Review the diff (\`git diff ${base}...HEAD\`) against this pack.`, '');
  o.push('## Acceptance criteria and their evidence', '');
  for (const a of t.ac) {
    if (a.struck) continue;
    o.push(`- [${a.done ? 'x' : ' '}] **AC${a.n}** · ${a.trace.join(', ')} · ${a.verify.join(', ')} — ${a.text.replace(/\n/g, ' / ')}`);
    o.push(...(a.evidence.length ? a.evidence.map(e => `  → ${e}`) : ['  → (no evidence yet)']));
  }
  o.push('');
  const rels = relevantDecisions(ctx, t.id).filter(r => r.tier === 'must');
  o.push('## Decision rules the change must follow', '');
  for (const r of rels) {
    const d = ctx.decisions.get(r.id);
    if (!d) continue;
    o.push(`### ${d.id} · ${d.title} [${d.status}]`, '');
    o.push(d.status === 'decided' ? decisionText(d) : '_Not decided: nothing it would decide may be built._', '');
  }
  const p = planOf(t);
  const changed = (git(['diff', '--name-only', `${base}...HEAD`]) ?? '').split('\n').filter(Boolean);
  o.push('## Plan against the diff', '');
  if (p.exists) {
    o.push(...p.steps.map(s => `- Step ${s.n} · ${s.acs.map(n => 'AC' + n).join(', ') || '—'} · ${s.title}`), '');
    const planned = new Set(p.files);
    const inPlan = (f: string) => planned.has(f) || [...planned].some(x => x.endsWith('/') && f.startsWith(x));
    const drift = changed.filter(f => !f.startsWith(DELIVERY_REL + '/') && !inPlan(f));
    const untouched = p.files.filter(f => !changed.some(c => c === f || (f.endsWith('/') && c.startsWith(f))));
    o.push(`- Changed but not in the plan: ${drift.length ? drift.map(f => '`' + f + '`').join(', ') : 'none'}`);
    o.push(`- In the plan but not changed: ${untouched.length ? untouched.map(f => '`' + f + '`').join(', ') : 'none'}`, '');
  } else o.push('_No plan file._', '');
  const stat = git(['diff', '--stat', `${base}...HEAD`]);
  o.push('## Diff stat', '', '```', (stat || '(no changes against the base branch)').trim(), '```', '');
  if (t.produces.length || t.consumes.length) o.push('## Contracts', '', `- Produces: ${t.produces.join(', ') || '—'}`, `- Consumes: ${t.consumes.join(', ') || '—'}`, '');
  if (p.rulings.length) o.push('## Rulings made during the build', '', ...p.rulings.map(r => r.line), '');
  o.push('## Gate', '');
  const g = gate(ctx, 'done', t.id);
  o.push(...g.map(l => `- ${l.level === 'ok' ? '✓' : l.level === 'fail' ? '✖' : '⚠'} ${l.msg}`), '');
  o.push(...languageRules());
  return o.join('\n');
}

function cmdPrBody(ctx: Ctx, t: Task) {
  const o: string[] = [];
  o.push(`Task: [${t.id} · ${t.title}](${rel(t.file)})`);
  if (planOf(t).exists || needsPlan(t)) o.push(`Plan: [${rel(planPath(t))}](${rel(planPath(t))})`);
  o.push('', '## Acceptance criteria', '');
  for (const a of t.ac) if (!a.struck) o.push(`- [${a.done ? 'x' : ' '}] **AC${a.n}** · ${a.trace.join(', ')} · ${a.verify.join(', ')} — ${a.text.replace(/\n/g, ' / ')}`);
  const applied = [...appliedIds(t)];
  if (applied.length) o.push('', `Decisions applied: ${applied.join(', ')}`);
  if (t.produces.length) o.push(`Produces: ${t.produces.join(', ')}`);
  if (t.blockedBy.length) o.push(`Builds on: ${t.blockedBy.map(b => b.id + (b.contract ? '#contract' : '')).join(', ')}`);
  o.push('', t.status === 'done' ? '`status: done` is on this branch: merging closes the task.' : 'Not done yet: run `/botsman done ' + t.id + '` on this branch before asking for review.');
  console.log(o.join('\n'));
}

// ---------- ledger ----------

// The lines of a plan file, and where the next ledger entry goes.
function ledgerLines(file: string): { lines: string[]; end: number } {
  let text = readFileSync(file, 'utf8');
  if (!/^## Ledger/m.test(text)) text = text.replace(/\s*$/, '\n\n## Ledger\n');
  const lines = text.split('\n');
  const i = lines.findIndex(l => /^## Ledger/.test(l));
  let end = i + 1;
  while (end < lines.length && !/^#{1,6}\s/.test(lines[end])) end++;
  while (end > i + 1 && !lines[end - 1].trim()) end--;
  return { lines, end };
}
function addToLedger(file: string, ...added: string[]) {
  const { lines, end } = ledgerLines(file);
  lines.splice(end, 0, ...added);
  writeFileSync(file, lines.join('\n'));
}

function cmdLedger(ctx: Ctx, t: Task, args: string[]) {
  const p = planOf(t);
  const val = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const add = val('--add'), ruling = val('--ruling'), promote = val('--promote');
  if (!add && !ruling && !promote) {
    if (!p.exists) { console.log(`${t.id}: no plan yet, so no ledger (${rel(p.file)})`); return; }
    console.log(`${t.id} ledger (${rel(p.file)}):`);
    console.log(p.ledger.length ? p.ledger.join('\n') : '  empty');
    const u = unpromoted(t, ctx.decisions);
    if (u.length) console.log(`\nArchitectural rulings still to promote with /botsman decide new: ${u.map(r => 'R' + r.n).join(', ')}`);
    return;
  }
  if (!p.exists) { console.error(`${t.id} has no plan: write ${rel(p.file)} first`); process.exit(1); }
  const { lines, end: j } = ledgerLines(p.file);
  if (promote) {
    const target = val('--to');
    if (!target || !isDecisionId(target)) { console.error('usage: ledger <TASK> --promote R2 --to <DECISION>'); process.exit(1); }
    if (!ctx.decisions.has(target)) { console.error(`${target} does not exist: write it first with /botsman decide new`); process.exit(1); }
    const n = Number(promote.replace(/^R/, ''));
    const k = lines.findIndex(l => l.match(RULING_RE)?.[1] === String(n));
    if (k < 0) { console.error(`no ruling R${n}`); process.exit(1); }
    lines[k] = lines[k].replace(/\s*→\s*\S+\s*$/, '') + ` → ${target}`;
  } else if (ruling) {
    const n = Math.max(0, ...p.rulings.map(r => r.n)) + 1;
    lines.splice(j, 0, `- **R${n}** · ${args.includes('--architectural') ? 'architectural' : 'local'} · ${today()} · ${ruling}`);
  } else {
    lines.splice(j, 0, `- ${nowStamp()} · ${add}`);
  }
  writeFileSync(p.file, lines.join('\n'));
  console.log(`updated ${rel(p.file)}`);
}

// ---------- standup ----------

function parseSince(s: string): Date {
  const m = s.match(/^(\d+)([hd])$/);
  if (m) return new Date(Date.now() - Number(m[1]) * (m[2] === 'h' ? 3600e3 : 86400e3));
  const d = new Date(s);
  if (isNaN(+d)) { console.error(`--since: "${s}" is not 24h, 3d or a date`); process.exit(1); }
  return d;
}

function cmdStandup(ctx: Ctx, sinceArg: string) {
  const since = parseSince(sinceArg);
  const iso = since.toISOString();
  const L: string[] = [`# Standup since ${iso.slice(0, 16).replace('T', ' ')} UTC`, ''];
  const log = git(['log', `--since=${iso}`, '-p', '--no-color', '--format=@@@%an', '--', `${DELIVERY_REL}/epics`]) ?? '';
  let author = '', file = '';
  const finished = new Map<string, string>(), dropped = new Map<string, string>(), added = new Map<string, string>();
  for (const line of log.split('\n')) {
    if (line.startsWith('@@@')) author = line.slice(3);
    else if (line.startsWith('+++ ')) file = line.slice(6);
    else if (line.startsWith('--- /dev/null')) file = '';
    else if (line === '+status: done') { const id = basename(file).match(TASK_FILE_RE)?.[1]; if (id && !finished.has(id)) finished.set(id, author); }
    else if (line === '+status: dropped') { const id = basename(file).match(TASK_FILE_RE)?.[1]; if (id) dropped.set(id, author); }
  }
  const addedLog = git(['log', `--since=${iso}`, '--diff-filter=A', '--name-only', '--format=@@@%an', '--', `${DELIVERY_REL}/epics`]) ?? '';
  for (const line of addedLog.split('\n')) {
    if (line.startsWith('@@@')) author = line.slice(3);
    else { const id = basename(line).match(TASK_FILE_RE)?.[1]; if (id && line.endsWith('.md') && !line.includes('/plans/')) added.set(id, author); }
  }
  const title = (id: string) => ctx.tasks.get(id)?.title ?? '';
  L.push('## Done', '');
  L.push(...(finished.size ? [...finished].map(([id, a]) => `- ${id} ${title(id)} (${a})`) : ['- nothing']), '');
  const merged = gh(['pr', 'list', '--state', 'merged', '--search', `merged:>=${iso.slice(0, 10)}`, '--limit', '50', '--json', 'number,title,author,headRefName']);
  if (merged) { try { const prs = JSON.parse(merged); if (prs.length) L.push('Merged pull requests:', ...prs.map((p: any) => `- #${p.number} ${p.title} (@${p.author?.login})`), ''); } catch { /* ignore */ } }
  L.push('## In flight', '');
  const { ready, inFlight } = rank(ctx);
  L.push(...(inFlight.length ? inFlight.map(id => { const s = ctx.states.get(id)!; return `- ${id} ${title(id)} — ${PHASE_LABEL[s.phase]} ${s.work?.pr ? 'PR #' + s.work.pr : s.work?.branch ?? ''}${who(s)}${s.flags.length ? ' · ⚠ ' + flagText(s) : ''}`; }) : ['- nothing']), '');
  L.push('## Ready to take', '');
  L.push(`${ready.length} task(s) ready.${ready.length ? ' Best:' : ''}`);
  for (const r of ready.slice(0, 3)) L.push(`- ${r.id} ${title(r.id)} — ${r.reasons.join(' · ')}`);
  L.push('');
  const DOC_FILE_RE = new RegExp(`^(${DEC_SRC}|${escRe(Q_PREFIX)}-\\d+)-`);
  const changedDocs = (dir: string) => [...new Set((git(['log', `--since=${iso}`, '--name-only', '--format=', '--', dir]) ?? '').split('\n').filter(Boolean).map(f => basename(f).match(DOC_FILE_RE)?.[1]).filter(Boolean) as string[])];
  const decs = changedDocs(DECISIONS_REL), qs = changedDocs(`${DELIVERY_REL}/questions`);
  if (decs.length || qs.length || added.size || dropped.size) {
    L.push('## Plan changes', '');
    const cap = (xs: string[], n = 12) => xs.length > n ? xs.slice(0, n).join(', ') + ` and ${xs.length - n} more` : xs.join(', ');
    if (decs.length) L.push(`- Decisions changed: ${cap(decs.sort((x, y) => x.localeCompare(y, 'en', { numeric: true })).map(d => `${d} [${ctx.decisions.get(d)?.status ?? '?'}]`))}`);
    if (qs.length) L.push(`- Questions changed: ${qs.map(q => `${q} [${ctx.questions.get(q)?.status ?? '?'}]`).join(', ')}`);
    if (added.size) L.push(`- New tasks: ${cap([...added.keys()])}`);
    if (dropped.size) L.push(`- Dropped: ${[...dropped.keys()].join(', ')}`);
    L.push('');
  }
  L.push('## Needs attention', '');
  const att: string[] = [];
  for (const [id, s] of ctx.states) if ((s.phase === 'progress' || s.phase === 'review') && s.stale.length) att.push(`- ${id} is in flight but stale: ${s.stale.join(', ')} changed`);
  for (const [id, s] of idleClaims(ctx)) att.push(`- Idle claim: ${idleLine(ctx, id, s)}`);
  for (const [id, pr] of ctx.merged) { const t = ctx.tasks.get(id); if (t?.status === 'todo' && !ctx.states.get(id)?.work) att.push(`- ${id}: PR #${pr} is merged but the task is not done; finish it with /botsman done`); }
  for (const [id, set] of holders(ctx).slice(0, 3)) att.push(`- ${holderLine(ctx, id, set.size)}`);
  const openQ = [...ctx.questions.values()].filter(q => q.status === 'open');
  if (openQ.length) att.push(`- Open questions: ${openQ.map(q => `${q.id} (ask ${q.ask})`).join(', ')}`);
  L.push(...(att.length ? att : ['- nothing']));
  console.log(L.join('\n'));
}

// ---------- IDs: next free, reservations, staging ----------

const RESERVATIONS = join(STAGING_DIR, 'reservations.json');
interface Reservation { id: string; for: string; at: string }
const readReservations = (): Reservation[] => (existsSync(RESERVATIONS) ? JSON.parse(readFileSync(RESERVATIONS, 'utf8')) : []);

function sleep(ms: number) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function withLock<T>(fn: () => T): T {
  mkdirSync(STAGING_DIR, { recursive: true });
  const lock = join(STAGING_DIR, '.lock');
  for (let i = 0; ; i++) {
    try { mkdirSync(lock); break; } catch {
      if (i > 200) { console.error(`could not lock ${rel(lock)}: remove it if no botsman is running`); process.exit(1); }
      sleep(25);
    }
  }
  try { return fn(); } finally { rmSync(lock, { recursive: true, force: true }); }
}

// Next free IDs for a task prefix, an epic (→ its prefix), the question prefix or the new-decision prefix. Counts the repo, every staging set and every reservation.
function nextIds(kind: string, n: number): string[] {
  const saved = STAGES; STAGES = stageKeys();
  const savedProblems = problems.length;
  const { tasks, epics } = loadTasks();
  const decisions = loadDecisions();
  const questions = loadQuestions();
  problems.length = savedProblems; STAGES = saved;
  let prefix = kind, pad = 2, ids: string[];
  if (epics.has(kind)) prefix = epics.get(kind)!.prefix;
  if (prefix === Q_PREFIX) { pad = 3; ids = [...questions.keys()]; }
  else if (prefix === NEW_DEC) { pad = 3; ids = [...decisions.keys()]; }
  else {
    if (![...epics.values()].some(e => e.prefix === prefix)) { console.error(`${prefix} is not an epic, an epic's task prefix, ${Q_PREFIX} (questions) or ${NEW_DEC} (decisions)`); process.exit(1); }
    ids = [...tasks.keys()];
  }
  // IDs taken on task branches and on the remote base branch count too, so two people never get the same one.
  const onBranches = idsOnBranches();
  ids = [...ids, ...readReservations().map(r => r.id), ...onBranches.tasks.keys(), ...onBranches.others];
  const re = new RegExp(`^${escRe(prefix)}-(\\d+)$`);
  const max = Math.max(0, ...ids.map(i => Number(i.match(re)?.[1] ?? 0)));
  return Array.from({ length: n }, (_, k) => `${prefix}-${String(max + 1 + k).padStart(pad, '0')}`);
}

function cmdReserve(kind: string, n: number, forKey: string) {
  const ids = withLock(() => {
    const got = nextIds(kind, n);
    const all = readReservations();
    for (const id of got) all.push({ id, for: forKey, at: new Date().toISOString() });
    writeFileSync(RESERVATIONS, JSON.stringify(all, null, 2));
    return got;
  });
  console.log(ids.join('\n'));
}

// ---------- add: one task, outside a breakdown ----------

function cmdAdd(): number {
  const usage = `usage: add [EPIC] "Title" [--kind ${KINDS.join('|')}] [--area ${AREAS.join('|')}] [--size ${SIZES.join('|')}] [--touches a,b] [--blocked-by ID,ID]`;
  const saved = problems.length;
  const { tasks, epics } = loadTasks();
  problems.length = saved;
  const named = positional[0] && epics.has(positional[0]);
  const epicId = named ? positional[0] : CFG.ids.backlog_epic;
  const title = positional.slice(named ? 1 : 0).join(' ').trim();
  if (!title) { console.error(usage); return 1; }
  if (!epicId) { console.error(`${epics.size ? `Name an epic (${[...epics.keys()].join(', ')})` : `There are no epics yet. Make one for one-off tasks: ${RUN} epic add "Backlog"`}, ${epics.size ? 'or' : 'and'} set ids.backlog_epic in .botsman/config.json to the epic that holds one-off tasks.\n${usage}`); return 1; }
  const epic = epics.get(epicId);
  if (!epic) { console.error(`unknown epic ${epicId} (config ids.backlog_epic)`); return 1; }
  const kind = optVal('--kind') ?? 'code', area = optVal('--area') ?? AREAS[0], size = optVal('--size') ?? (epicId === CFG.ids.backlog_epic ? 'small' : 'standard');
  if (!KINDS.includes(kind)) { console.error(`--kind must be one of ${KINDS.join(', ')}`); return 1; }
  if (!AREAS.includes(area)) { console.error(`--area must be one of ${AREAS.join(', ')}`); return 1; }
  if (!SIZES.includes(size)) { console.error(`--size must be one of ${SIZES.join(', ')}`); return 1; }
  const csv = (flag: string) => (optVal(flag) ?? '').split(',').map(x => x.trim()).filter(Boolean);
  const touches = csv('--touches'), blockedBy = csv('--blocked-by');
  for (const m of touches) if (!moduleOk(m.replace(/:read$/, ''))) { console.error(`--touches: unknown module ${m} (config modules)`); return 1; }
  for (const b of blockedBy) if (!tasks.has(b.replace(/#contract$/, ''))) { console.error(`--blocked-by: unknown task ${b}`); return 1; }
  const tplFile = join(DELIVERY, '_templates', 'task.md');
  if (!existsSync(tplFile)) { console.error(`${rel(tplFile)} is missing: restore it with init`); return 1; }
  const tpl = readFileSync(tplFile, 'utf8');
  const end = tpl.indexOf('\n---', 4);
  if (!tpl.startsWith('---\n') || end < 0) { console.error(`${rel(tplFile)} has no frontmatter`); return 1; }
  const quote = (v: string) => (/^[\w .,()/-]+$/.test(v) && !/^(null|true|false|~)$/.test(v) ? v : v.includes('"') ? `'${v.replace(/'/g, '’')}'` : `"${v}"`);
  const slug = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '') || 'task';
  const file = withLock(() => {
    const id = nextIds(epic.prefix, 1)[0];
    let head = tpl.slice(4, end);
    const set = (key: string, value: string) => {
      const re = new RegExp(`^${key}:.*$`, 'm');
      head = re.test(head) ? head.replace(re, () => `${key}: ${value}`) : `${head}\n${key}: ${value}`;
    };
    set('id', id); set('title', quote(title)); set('epic', epic.id); set('kind', kind); set('area', area); set('size', size);
    if (touches.length) set('touches', `[${touches.join(', ')}]`);
    if (blockedBy.length) set('blocked_by', `[${blockedBy.map(b => `"${b}"`).join(', ')}]`);
    set('decisions_synced', today());
    const body = tpl.slice(end).replace(/^# .*$/m, () => `# ${id} · ${title}`).replace('YYYY-MM-DD created', `${today()} created`)
      .replace(/^ +\(at done, the evidence goes under each AC[^\n]*\)\n/m, '');   // the template's hint line would read as AC text
    const f = join(epic.dir, `${id}-${slug}.md`);
    writeFileSync(f, `---\n${head}${body}`);
    return { id, f };
  });
  if (JSON_OUT) emit('add', { id: file.id, file: rel(file.f), epic: epic.id, size });
  else console.log(`created ${rel(file.f)}\nFill in Context, Requirements and the acceptance criteria, then run: ${RUN} check`);
  return 0;
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const n of readdirSync(dir)) { const f = join(dir, n); statSync(f).isDirectory() ? out.push(...walkFiles(f)) : out.push(f); }
  return out;
}

function cmdStageList() {
  const keys = stageKeys();
  if (!keys.length) { console.log('Nothing staged.'); return; }
  for (const k of keys) {
    const root = join(STAGING_DIR, k);
    const files = walkFiles(root).map(f => relative(root, f));
    console.log(`${k}: ${files.length} file(s)`);
    for (const f of files) console.log(`  ${existsSync(join(ROOT, f)) ? 'changes' : 'new    '}  ${f}`);
  }
  const res = readReservations();
  if (res.length) console.log(`\nReserved IDs: ${res.map(r => `${r.id} (${r.for})`).join(', ')}`);
}

function cmdStageApply(keyArg: string, force: boolean): number {
  const keys = keyArg === 'all' ? stageKeys() : [keyArg];
  for (const k of keys) {
    const root = join(STAGING_DIR, k);
    if (!existsSync(root)) { console.error(`nothing staged for ${k}`); return 1; }
    problems.length = 0; planCache.clear();
    STAGES = [k];
    const ctx = load(false);
    check(ctx);
    const errors = problems.filter(p => p.level === 'error');
    if (errors.length && !force) {
      console.log(`${k}: not applied, check --staging ${k} has errors:`);
      printProblems();
      return 1;
    }
    const files = walkFiles(root).map(f => relative(root, f));
    cpSync(root, ROOT, { recursive: true });
    rmSync(root, { recursive: true, force: true });
    withLock(() => { if (existsSync(RESERVATIONS)) writeFileSync(RESERVATIONS, JSON.stringify(readReservations().filter(r => r.for !== k), null, 2)); });
    console.log(`${k}: applied ${files.length} file(s)`);
    for (const f of files) console.log(`  ${f}`);
  }
  if (!stageKeys().length && existsSync(RESERVATIONS)) rmSync(RESERVATIONS);
  return 0;
}

// ---------- Linear: a one-way mirror of the plan (repo → Linear) ----------
// Epics become projects, tasks become issues. The computed state picks the column; blocked_by becomes
// "blocks" relations. Only issues carrying the sync label (config linear.label) are touched, and edits made in Linear to
// what the sync owns (title, description, state, its labels, project, priority) are overwritten.

const LINEAR_API = 'https://api.linear.app/graphql';

// The board is computed from the checkout the sync runs in: the task files of the current branch (on a task branch a
// task is done before its merge), the task branches as of the last fetch, and the pull requests gh can list. Run
// anywhere but on a clean base branch level with the remote, a sync would move cards to the wrong states.
const SYNC_INPUTS = [DELIVERY_REL, DECISIONS_REL, '.botsman/config.json', ...(SELF === SCRIPT ? [] : [dirname(SELF)])];

function localSyncProblem(): string | null {
  const { base, remote } = CFG.git;
  const branch = currentBranch();
  if (branch !== base) return `this checkout is on ${branch ?? 'no branch'}: switch to ${base}`;
  const changes = git(['status', '--porcelain', '--', ...SYNC_INPUTS]);
  if (changes === null) return 'git status failed';
  if (changes.trim()) return `${SYNC_INPUTS.join(', ')} have uncommitted changes: commit them on a task branch, or remove them`;
  if (run('git', ['fetch', '--prune', '--quiet', remote], 60000) === null) return `git fetch ${remote} failed`;
  if (git(['rev-parse', 'HEAD'])?.trim() !== git(['rev-parse', `${remote}/${base}`])?.trim()) return `${base} is not level with ${remote}/${base}: run git pull --ff-only, or push what only this checkout has through a pull request`;
  return null;
}

function refuseLocalSync(problem: string, target = 'linear'): never {
  if (target !== 'linear') {
    console.error(`Not syncing to GitHub Issues from this checkout: ${problem}.`);
    console.error(`The mirror is computed from the checkout the sync runs in, so a local sync runs only on a clean ${CFG.git.base} level with ${CFG.git.remote}/${CFG.git.base}. To preview from here: sync github --dry-run.`);
    process.exit(1);
  }
  console.error(`Not syncing to Linear from this checkout: ${problem}.`);
  console.error(`The board is computed from the checkout the sync runs in, so a local sync runs only on a clean ${CFG.git.base} level with ${CFG.git.remote}/${CFG.git.base}, with gh logged in.`);
  console.error('To preview from here: sync linear --dry-run. To refresh the board now: run the "Linear sync" workflow on GitHub (Actions → Linear sync → Run workflow).');
  process.exit(1);
}

function linearKey(): string | null {
  if (process.env.LINEAR_API_KEY) return process.env.LINEAR_API_KEY.trim();
  const f = join(ROOT, '.env');
  if (!existsSync(f)) return null;
  const m = readFileSync(f, 'utf8').match(/^\s*LINEAR_API_KEY\s*=\s*["']?([^"'\s]+)/m);
  return m ? m[1] : null;
}

async function lq(key: string, query: string, variables: any = {}): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(LINEAR_API, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: key }, body: JSON.stringify({ query, variables }) });
    const body: any = await res.json().catch(() => ({}));
    const limited = res.status === 429 || (body.errors ?? []).some((e: any) => e.extensions?.code === 'RATELIMITED');
    if (limited && attempt < 4) { await new Promise(r => setTimeout(r, 3000 * (attempt + 1))); continue; }
    if (!res.ok || body.errors) throw new Error(`Linear API: ${(body.errors ?? []).map((e: any) => [e.message, e.extensions?.userPresentableMessage, JSON.stringify(e.extensions?.validationErrors ?? '')].filter(x => x && x !== '""').join(' — ')).join('; ') || res.status}\n  in: ${query.trim().split('\n')[0].slice(0, 90)}`);
    return body.data;
  }
}

async function pool<T>(items: T[], size: number, fn: (x: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, async () => { while (queue.length) await fn(queue.shift()!); }));
}

// The longest chain of open tasks, from the root with the longest chain behind it.
function criticalPath(ctx: Ctx): string[] {
  const wv = waves(ctx.tasks);
  const openIds = [...ctx.tasks.values()].filter(open).map(t => t.id);
  const roots = openIds.filter(id => (wv.get(id) ?? 0) === 0).sort((a, b) => ctx.chain.get(b)! - ctx.chain.get(a)!);
  const path: string[] = [];
  let cur: string | undefined = roots[0];
  while (cur) { path.push(cur); cur = (ctx.deps.get(cur) ?? []).filter(d => open(ctx.tasks.get(d)!)).sort((a, b) => ctx.chain.get(b)! - ctx.chain.get(a)!)[0]; }
  return path;
}

function repoUrl(): string {
  if (CFG.linear.repo_url) return CFG.linear.repo_url.replace(/\/$/, '');
  const u = git(['remote', 'get-url', CFG.git.remote])?.trim() ?? '';
  const m = u.match(/github\.com[:/](.+?)(?:\.git)?$/);
  return m ? `https://github.com/${m[1]}` : '';
}

const hash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 10);
const FOOTER_RE = /botsman:([^\s:`]+):([0-9a-f]{10})/;
const footer = (id: string, h: string, target = 'linear') => `\n\n---\n*Mirrored from the repo by \`botsman sync ${target}\`. Change the file in the repo, not this card: edits here are overwritten.*  \n\`botsman:${id}:${h}\``;

function linearIssueBody(ctx: Ctx, t: Task, repo: string): string {
  const s = ctx.states.get(t.id)!;
  const blob = (f: string) => `${repo}/blob/${CFG.git.base}/${rel(f)}`;
  const o: string[] = [];
  o.push(`**${PHASE_LABEL[s.phase]}**${s.flags.length ? ' · ' + flagText(s) : ''}${t.placeholders.length ? ' · 🧩 ' + t.placeholders.join(', ') : ''}`);
  o.push(`[Task file](${blob(t.file)}) · ${t.kind} · ${t.area} · touches ${t.touches.join(', ') || '—'}${s.work?.pr ? ` · [PR #${s.work.pr}](${repo}/pull/${s.work.pr})` : ''}`);
  const wait: string[] = [];
  for (const b of s.blockers) { const bt = ctx.tasks.get(b.replace(/#contract$/, '')); wait.push(`- ⛔ **${b}** ${bt?.title ?? ''}${b.endsWith('#contract') ? ' (its API contract)' : ''}`); }
  for (const d of s.decisionsOpen) { const dd = ctx.decisions.get(d); wait.push(`- ⚖️ **${d}** ${dd?.title ?? ''} [${dd?.status ?? '?'}]${dd ? ` — [decision](${blob(dd.file)})` : ''}`); }
  for (const q of s.questionsOpen) { const qq = ctx.questions.get(q); wait.push(`- ❓ **${q}** ${qq?.title ?? ''} (ask ${qq?.ask ?? '?'})`); }
  for (const d of s.stale) wait.push(`- ♻️ **${d}** changed after this task was written: it needs a re-check`);
  for (const d of t.placeholders) wait.push(`- 🧩 **${d}** ${ctx.decisions.get(d)?.title ?? ''}: built with placeholder values until decided`);
  if (wait.length) o.push('', '**Waiting on**', ...wait);
  if (t.produces.length) o.push('', `**Produces:** ${t.produces.map(p => '`' + p + '`').join(', ')}`);
  if (t.consumes.length) o.push(`**Consumes:** ${t.consumes.map(p => '`' + p + '`').join(', ')}`);
  for (const name of ['Context', 'Requirements']) { const sec = section(t.body, name); if (sec) o.push('', `### ${name}`, sec); }
  const live = t.ac.filter(a => !a.struck);
  if (live.length) {
    o.push('', '### Acceptance criteria');
    for (const a of live) {
      const lines = a.text.split('\n');
      o.push(`- [${a.done ? 'x' : ' '}] **AC${a.n}** · ${a.trace.join(', ')} · ${a.verify.join(', ')} — ${lines[0]}`);
      for (const l of [...lines.slice(1), ...a.evidence.map(e => '→ ' + e)]) o.push(`  ${l}`);
    }
  }
  return o.join('\n');
}

function linearProjectBody(e: Epic, repo: string): string {
  const o: string[] = [];
  o.push(`[EPIC.md](${repo}/blob/${CFG.git.base}/${rel(e.file)}) · prefix ${e.prefix} · modules ${e.modules.join(', ') || '—'} · depends on ${e.dependsOn.join(', ') || '—'}`);
  o.push(`Discussed: ${e.discussed ?? 'not yet'} · Verified: ${e.verified ?? 'not yet'}`);
  for (const name of ['Goal', 'Scope', 'Out of scope', 'Exit criteria']) { const sec = section(e.body, name); if (sec) o.push('', `### ${name}`, sec); }
  return o.join('\n');
}

async function cmdSyncLinear(ctx: Ctx, dry: boolean) {
  const key = linearKey();
  if (!key) { console.error('No LINEAR_API_KEY: set it in the environment or in .env (never commit it).'); process.exit(1); }
  const teamKey = CFG.linear.team;
  if (!teamKey) { console.error('Set linear.team in .botsman/config.json (the team key, for example ENG).'); process.exit(1); }
  const repo = repoUrl();
  const say = (m: string) => console.log(dry ? `[dry-run] ${m}` : m);
  const stats = { created: 0, updated: 0, unchanged: 0, canceled: 0, relAdded: 0, relRemoved: 0, links: 0, projects: 0, labels: 0 };

  // Team, states, labels, users, projects.
  const tq = await lq(key, `query($k: String!) { teams(filter: { key: { eq: $k } }) { nodes { id key states { nodes { id name } } } } }`, { k: teamKey });
  const team = tq.teams.nodes[0];
  if (!team) { console.error(`No Linear team with key ${teamKey}.`); process.exit(1); }
  team.labels = (await lq(key, `query($id: String!) { team(id: $id) { labels(first: 250) { nodes { id name } } } }`, { id: team.id })).team.labels;
  team.projects = (await lq(key, `query($id: String!) { team(id: $id) { projects(first: 100) { nodes { id name content } } } }`, { id: team.id })).team.projects;
  const td = await lq(key, `{ users(first: 100) { nodes { id name displayName email active } } }`);
  const stateId = new Map<string, string>(team.states.nodes.map((s: any) => [s.name, s.id]));
  for (const [phase, name] of Object.entries(CFG.linear.states)) if (!stateId.has(name as string)) { console.error(`Linear team ${teamKey} has no state "${name}" (for ${phase}). Add it, or change linear.states.`); process.exit(1); }
  const labelId = new Map<string, string>(team.labels.nodes.map((l: any) => [l.name, l.id]));

  // Labels the sync owns.
  // Linear refuses emoji in label names.
  const flagLabel: Record<string, string> = { blocked: 'blocked', decision: 'waits on decision', question: 'needs an answer', stale: 'stale' };
  const color = (n: string) => n === LABEL ? '#95a2b3' : n.startsWith('kind:') ? '#5e6ad2' : n.startsWith('area:') ? '#26b5ce' : n.includes('critical') ? '#eb5757' : '#f2994a';
  const owned = new Set<string>([LABEL, 'critical path', 'placeholders', ...Object.values(flagLabel), ...KINDS.map(k => 'kind:' + k), ...AREAS.map(a => 'area:' + a)]);
  for (const name of owned) {
    if (labelId.has(name)) continue;
    stats.labels++;
    if (dry) { say(`create label ${name}`); labelId.set(name, `new:${name}`); continue; }
    const r = await lq(key, `mutation($i: IssueLabelCreateInput!) { issueLabelCreate(input: $i) { issueLabel { id } } }`, { i: { name, color: color(name), teamId: team.id } });
    labelId.set(name, r.issueLabelCreate.issueLabel.id);
  }
  const ownedIds = new Set([...owned].map(n => labelId.get(n)!));

  // Projects, one per epic.
  const projectId = new Map<string, string>();
  for (const e of ctx.epics.values()) {
    const name = `${e.id} · ${e.title}`;
    const body = linearProjectBody(e, repo);
    const content = body + footer(e.id, hash(name + body));
    const description = (section(e.body, 'Goal') ?? e.title).replace(/\s+/g, ' ').slice(0, 250);
    const cur = team.projects.nodes.find((p: any) => p.name.startsWith(e.id + ' ·') || (p.content ?? '').match(FOOTER_RE)?.[1] === e.id);
    if (!cur) {
      stats.projects++;
      if (dry) { say(`create project ${name}`); projectId.set(e.id, `new:${e.id}`); continue; }
      const r = await lq(key, `mutation($i: ProjectCreateInput!) { projectCreate(input: $i) { project { id } } }`, { i: { name, description, content, teamIds: [team.id] } });
      projectId.set(e.id, r.projectCreate.project.id);
      continue;
    }
    projectId.set(e.id, cur.id);
    if ((cur.content ?? '').match(FOOTER_RE)?.[2] !== hash(name + body) || cur.name !== name) {
      stats.projects++;
      if (dry) say(`update project ${name}`);
      else await lq(key, `mutation($id: String!, $i: ProjectUpdateInput!) { projectUpdate(id: $id, input: $i) { success } }`, { id: cur.id, i: { name, description, content } });
    }
  }

  // Issues the sync manages: those with the sync label.
  const existing: any[] = [];
  if (!labelId.get(LABEL)!.startsWith('new:')) {
    let after: string | null = null;
    do {
      const r: any = await lq(key, `query($k: String!, $label: String!, $after: String) { issues(first: 25, after: $after, includeArchived: false,
          filter: { team: { key: { eq: $k } }, labels: { name: { eq: $label } } }) {
          nodes { id identifier title description priority sortOrder state { id } project { id } assignee { id } labels(first: 20) { nodes { id } }
            relations(first: 20) { nodes { id type relatedIssue { id } } } attachments(first: 10) { nodes { url } } }
          pageInfo { hasNextPage endCursor } } }`, { k: teamKey, label: LABEL, after });
      existing.push(...r.issues.nodes);
      after = r.issues.pageInfo.hasNextPage ? r.issues.pageInfo.endCursor : null;
    } while (after);
  }
  const taskOf = (i: any) => (i.description ?? '').match(FOOTER_RE)?.[1] ?? i.title.match(new RegExp(`^(${TASK_ID}) · `))?.[1];
  const byTask = new Map<string, any>();
  for (const i of existing) { const id = taskOf(i); if (id && !byTask.has(id)) byTask.set(id, i); }

  // People: owner or PR author → Linear user, through linear.users (login → email or name), else a name match.
  const users: any[] = td.users.nodes.filter((u: any) => u.active);
  const userFor = (login: string | null | undefined): string | null => {
    if (!login) return null;
    const want = ((CFG.linear.users as Record<string, string>)[login] ?? login).toLowerCase();
    return users.find((u: any) => [u.email, u.displayName, u.name].some((x: string) => x?.toLowerCase() === want))?.id ?? null;
  };

  // Board order: in flight, then ready in the order `next` gives, then waiting by wave, then the rest.
  const crit = new Set(criticalPath(ctx));
  const wv = waves(ctx.tasks);
  const { ready, inFlight } = rank(ctx);
  const order = [...inFlight, ...ready.map(r => r.id),
    ...[...ctx.states].filter(([, s]) => s.phase === 'waiting').map(([id]) => id).sort((a, b) => (wv.get(a)! - wv.get(b)!) || (ctx.chain.get(b)! - ctx.chain.get(a)!)),
    ...[...ctx.states].filter(([, s]) => s.phase === 'done' || s.phase === 'dropped').map(([id]) => id)];

  const issueId = new Map<string, string>();
  await pool([...ctx.tasks.values()], 4, async t => {
    const s = ctx.states.get(t.id)!;
    const title = `${t.id} · ${t.title}`;
    const body = linearIssueBody(ctx, t, repo);
    const h = hash(title + body);
    const description = body + footer(t.id, h);
    const labels = [LABEL, 'kind:' + t.kind, 'area:' + t.area, ...s.flags.map(f => flagLabel[f]), ...(t.placeholders.length ? ['placeholders'] : []), ...(crit.has(t.id) ? ['critical path'] : [])].map(n => labelId.get(n)!);
    const want: any = {
      stateId: stateId.get((CFG.linear.states as Record<string, string>)[s.phase]),
      projectId: projectId.get(t.epic), priority: crit.has(t.id) ? 2 : 0, sortOrder: order.indexOf(t.id) * 100,
    };
    const assignee = userFor(s.work?.author ?? t.owner);
    if (assignee) want.assigneeId = assignee;
    const cur = byTask.get(t.id);
    if (!cur) {
      stats.created++;
      if (dry) { say(`create ${title} → ${(CFG.linear.states as any)[s.phase]}`); return; }
      const r = await lq(key, `mutation($i: IssueCreateInput!) { issueCreate(input: $i) { issue { id identifier } } }`, { i: { ...want, teamId: team.id, title, description, labelIds: labels } });
      issueId.set(t.id, r.issueCreate.issue.id);
      return;
    }
    issueId.set(t.id, cur.id);
    const curLabels: string[] = cur.labels.nodes.map((l: any) => l.id);
    const finalLabels = [...new Set([...curLabels.filter(l => !ownedIds.has(l)), ...labels])];
    const patch: any = {};
    if (cur.title !== title) patch.title = title;
    if ((cur.description ?? '').match(FOOTER_RE)?.[2] !== h) patch.description = description;
    if (cur.state?.id !== want.stateId) patch.stateId = want.stateId;
    if (cur.project?.id !== want.projectId) patch.projectId = want.projectId;
    if (cur.priority !== want.priority) patch.priority = want.priority;
    if (Math.abs((cur.sortOrder ?? 0) - want.sortOrder) > 0.5) patch.sortOrder = want.sortOrder;
    if (want.assigneeId && cur.assignee?.id !== want.assigneeId) patch.assigneeId = want.assigneeId;
    if (finalLabels.length !== curLabels.length || finalLabels.some(l => !curLabels.includes(l))) patch.labelIds = finalLabels;
    if (!Object.keys(patch).length) { stats.unchanged++; return; }
    stats.updated++;
    if (dry) { say(`update ${cur.identifier} ${t.id}: ${Object.keys(patch).join(', ')}`); return; }
    await lq(key, `mutation($id: String!, $i: IssueUpdateInput!) { issueUpdate(id: $id, input: $i) { success } }`, { id: cur.id, i: patch });
  });

  // Managed issues whose task no longer exists go to Canceled.
  const canceledState = stateId.get(CFG.linear.states.dropped)!;
  for (const [id, i] of byTask) if (!ctx.tasks.has(id) && i.state?.id !== canceledState) {
    stats.canceled++;
    if (dry) say(`cancel ${i.identifier} (${id} is not in the repo)`);
    else await lq(key, `mutation($id: String!, $i: IssueUpdateInput!) { issueUpdate(id: $id, input: $i) { success } }`, { id: i.id, i: { stateId: canceledState } });
  }

  // Relations: blocker "blocks" blocked, for every blocked_by edge except a merged contract.
  const managed = new Set(issueId.values());
  const wantRel = new Set<string>();
  for (const t of ctx.tasks.values()) for (const b of t.blockedBy) {
    const bt = ctx.tasks.get(b.id);
    if (!bt || (b.contract && bt.contract === 'merged')) continue;
    const from = issueId.get(b.id), to = issueId.get(t.id);
    if (from && to) wantRel.add(`${from}>${to}`);
  }
  const haveRel = new Map<string, string>();
  for (const i of existing) for (const r of i.relations.nodes) if (r.type === 'blocks' && managed.has(r.relatedIssue?.id)) haveRel.set(`${i.id}>${r.relatedIssue.id}`, r.id);
  const addRel = [...wantRel].filter(k => !haveRel.has(k));
  const delRel = [...haveRel].filter(([k]) => !wantRel.has(k));
  stats.relAdded = dry ? [...ctx.tasks.values()].reduce((n, t) => n + t.blockedBy.length, 0) - haveRel.size : addRel.length;
  stats.relRemoved = delRel.length;
  if (!dry) {
    await pool(addRel, 4, async k => { const [a, b] = k.split('>'); await lq(key, `mutation($i: IssueRelationCreateInput!) { issueRelationCreate(input: $i) { success } }`, { i: { issueId: a, relatedIssueId: b, type: 'blocks' } }); });
    await pool(delRel, 4, async ([, id]) => { await lq(key, `mutation($id: String!) { issueRelationDelete(id: $id) { success } }`, { id }); });
  }

  // A link to the pull request in the issue's sidebar.
  for (const t of ctx.tasks.values()) {
    const pr = ctx.states.get(t.id)!.work?.pr;
    const iid = issueId.get(t.id);
    if (!pr || !iid || !repo) continue;
    const url = `${repo}/pull/${pr}`;
    if (byTask.get(t.id)?.attachments.nodes.some((a: any) => a.url === url)) continue;
    stats.links++;
    if (dry) say(`link PR #${pr} to ${t.id}`);
    else await lq(key, `mutation($i: AttachmentCreateInput!) { attachmentCreate(input: $i) { success } }`, { i: { issueId: iid, url, title: `PR #${pr}`, subtitle: t.id } });
  }

  console.log(`${dry ? '[dry-run] ' : ''}Linear ${teamKey}: ${stats.created} created, ${stats.updated} updated, ${stats.unchanged} unchanged, ${stats.canceled} canceled · relations +${stats.relAdded} −${stats.relRemoved} · ${stats.projects} project(s) written · ${stats.labels} label(s) created · ${stats.links} PR link(s). Work in flight from ${ctx.workSource}.`);
}

// ---------- session start (a SessionStart hook prints this into the session) ----------

function cmdSessionStart() {
  if (!CFG.session_start.enabled) return;
  if (!CFG.session_start.github) process.env.BOTSMAN_NO_GH = '1';
  try {
    const ctx = load(true);
    check(ctx);
    const errors = problems.filter(p => p.level === 'error').length;
    const L: string[] = [`${CFG.project.name ? CFG.project.name + ' delivery' : 'Delivery'}: run work through the /botsman skill (${DELIVERY_REL}/README.md). The task files are the plan; \`${RUN}\` computes every state.`];
    const branch = currentBranch();
    const cur = taskOfBranch(branch);
    if (cur && ctx.tasks.has(cur)) {
      const t = ctx.tasks.get(cur)!; const s = ctx.states.get(cur)!; const p = planOf(t);
      L.push(`This checkout is on ${branch}: ${t.id} · ${t.title} [${PHASE_LABEL[s.phase]}${s.flags.length ? ' ' + flagText(s) : ''}].`);
      L.push(p.exists ? `Plan ${rel(p.file)}: ${p.steps.length} steps. Ledger, last entries:` : `No plan yet: ${needsPlan(t) ? 'write it before code (/botsman take step 5).' : `none needed (${laneText(t)}).`}`);
      if (p.exists) L.push(...(p.ledger.slice(-3).map(l => '  ' + l)), ...(p.ledger.length ? [] : ['  (empty)']));
      L.push(t.status === 'done' ? `${t.id} is marked done on this branch: get the PR reviewed and merged.` : `Resume with /botsman build ${t.id}, or finish with /botsman done ${t.id} on this branch before review.`);
    }
    if (!ctx.epics.size) L.push(`No epics yet. ${intakeData(ctx).next}`);
    const { ready, inFlight } = rank(ctx);
    L.push(`In flight (local branches): ${inFlight.join(', ') || 'nothing'}. Ready: ${ready.length}${ready.length ? ' (best: ' + ready.slice(0, 3).map(r => r.id).join(', ') + ')' : ''}.`);
    if (!ready.length && ctx.epics.size) L.push(`What to do now: ${wayOn(ctx)[0].replace(/\.$/, '')}.`);
    const top = holders(ctx).slice(0, 2);
    if (top.length) L.push(`Holding the most work: ${top.map(([id, set]) => `${id} (${set.size})`).join(', ')}.`);
    const idle = idleClaims(ctx);
    if (idle.length) L.push(`Idle claims (${CFG.claims.stale_days}+ days): ${idle.map(([id, s]) => `${id} (${s.idleDays}d)`).join(', ')}.`);
    for (const r of openRuns()) L.push(`Regatta ${r.run} of ${r.task} is open (${r.status}). Go on with /botsman regatta resume ${r.task}.`);
    if (stageKeys().length) L.push(`Staged breakdown not applied yet: ${stageKeys().join(', ')} (botsman stage-list).`);
    if (errors) L.push(`botsman check has ${errors} error(s): run it before changing the plan.`);
    L.push('Iron laws: no code without an approved plan; no "done" without evidence for every AC; only decided decisions are a spec; never reuse an ID.');
    console.log(L.join('\n'));
  } catch (e: any) {
    console.log(`botsman session-start failed (${e.message}). Run ${RUN} check.`);
  }
}

// ---------- generate ----------

function genBoard(ctx: Ctx): string {
  const file = join(DELIVERY, 'BOARD.md');
  const o: string[] = [GENERATED('generate'), '# Board', ''];
  const count = (p: State['phase']) => [...ctx.states.values()].filter(s => s.phase === p).length;
  o.push(`**${ctx.tasks.size} tasks** · ${PHASE_LABEL.ready} ${count('ready')} · ${PHASE_LABEL.progress} ${count('progress')} · ${PHASE_LABEL.review} ${count('review')} · ${PHASE_LABEL.waiting} ${count('waiting')} · ${PHASE_LABEL.done} ${count('done')}`);
  o.push('');
  o.push(`Legend: ⛔ blocked by a task · ⚖️ waits on a decision · ❓ needs clarification · ♻️ a decision it relies on changed · 🧩 builds with placeholders. Work in flight comes from ${ctx.workSource}.`);
  o.push('');
  const { ready, inFlight } = rank(ctx);
  o.push('## In flight', '');
  if (!inFlight.length) o.push('Nothing in progress.', '');
  else { o.push('| Task | Title | State | Branch / PR |', '|---|---|---|---|'); for (const id of inFlight) { const s = ctx.states.get(id)!; o.push(`| ${link(DELIVERY, ctx.tasks.get(id)!.file, id)} | ${esc(ctx.tasks.get(id)!.title)} | ${PHASE_LABEL[s.phase]} | ${s.work?.pr ? '#' + s.work.pr : s.work?.branch ?? ''}${who(s)} |`); } o.push(''); }
  o.push('## Ready, in the order `next` suggests', '');
  if (!ready.length) o.push('Nothing is ready.', '');
  else { o.push('| # | Task | Title | Area | Why now |', '|---|---|---|---|---|'); ready.forEach((r, i) => { const t = ctx.tasks.get(r.id)!; o.push(`| ${i + 1} | ${link(DELIVERY, t.file, r.id)} | ${esc(t.title)} | ${t.area} | ${esc(r.reasons.join(' · '))}${t.placeholders.length ? ' · 🧩 ' + t.placeholders.join(', ') : ''} |`); }); o.push(''); }
  o.push('## By epic', '');
  for (const e of ctx.epics.values()) {
    const ts = [...ctx.tasks.values()].filter(t => t.epic === e.id);
    const done = ts.filter(t => t.status === 'done').length;
    const marks = [e.discussed ? 'discussed' : null, e.verified ? `verified ${e.verified}` : null].filter(Boolean).join(', ');
    o.push(`### ${link(DELIVERY, e.file, `${e.id} · ${e.title}`)} — ${done}/${ts.length} done${marks ? ' · ' + marks : ''}`, '');
    if (!ts.length) { o.push(`_Not broken down yet: run \`/botsman ${e.discussed ? 'breakdown' : 'discuss'} ${e.id}\`._`, ''); continue; }
    o.push('| Task | Title | Kind | Area | State | Waiting on |', '|---|---|---|---|---|---|');
    for (const t of ts) { const s = ctx.states.get(t.id)!; o.push(`| ${link(DELIVERY, t.file, t.id)} | ${esc(t.title)} | ${t.kind} | ${t.area} | ${PHASE_LABEL[s.phase]} | ${esc(flagText(s))}${t.placeholders.length ? ' 🧩 ' + t.placeholders.join(', ') : ''} |`); }
    o.push('');
  }
  writeFileSync(file, o.join('\n'));
  return file;
}

function genRoadmap(ctx: Ctx): string {
  const file = join(DELIVERY, 'ROADMAP.md');
  const wv = waves(ctx.tasks);
  const o: string[] = [GENERATED('generate'), '# Roadmap', ''];
  o.push('Waves are levels of the dependency graph of open tasks. Tasks in one wave do not depend on each other, so they can run at the same time. Wave 0 has no open task blockers (it may still wait on decisions). Done and dropped tasks are left out.', '');
  const openIds = [...ctx.tasks.values()].filter(open).map(t => t.id);
  const path = criticalPath(ctx);
  o.push(`## Critical path (${path.length} tasks)`, '');
  o.push(path.length ? path.map(id => link(DELIVERY, ctx.tasks.get(id)!.file, id)).join(' → ') : '—', '');
  const maxW = Math.max(-1, ...openIds.map(id => wv.get(id) ?? 0));
  o.push('## Waves', '');
  o.push('| Wave | Tasks |', '|---|---|');
  for (let w = 0; w <= maxW; w++) {
    const ids = openIds.filter(id => wv.get(id) === w).sort();
    o.push(`| ${w} | ${ids.map(id => `${link(DELIVERY, ctx.tasks.get(id)!.file, id)}${path.includes(id) ? '★' : ''}`).join(' ')} |`);
  }
  o.push('', '★ on the critical path.', '');
  o.push('## Epics by wave', '');
  o.push('| Epic | Open tasks | Waves | Waits on epics |', '|---|---|---|---|');
  for (const e of ctx.epics.values()) {
    const ids = openIds.filter(id => ctx.tasks.get(id)!.epic === e.id);
    const ws = ids.map(id => wv.get(id)!);
    o.push(`| ${link(DELIVERY, e.file, e.id + ' · ' + e.title)} | ${ids.length} | ${ws.length ? Math.min(...ws) + '–' + Math.max(...ws) : '—'} | ${e.dependsOn.join(', ') || '—'} |`);
  }
  o.push('', '## Task graph', '', '```mermaid', 'flowchart LR');
  for (const id of openIds) {
    const t = ctx.tasks.get(id)!; const s = ctx.states.get(id)!;
    const cls = s.phase === 'ready' ? ':::ready' : s.phase === 'progress' || s.phase === 'review' ? ':::doing' : s.decisionsOpen.length ? ':::decision' : '';
    o.push(`  ${id.replace('-', '_')}["${id}<br/>${t.title.replace(/"/g, "'")}"]${cls}`);
  }
  for (const id of openIds) for (const b of ctx.tasks.get(id)!.blockedBy) if (ctx.tasks.get(b.id) && open(ctx.tasks.get(b.id)!)) o.push(`  ${b.id.replace('-', '_')} ${b.contract ? '-. contract .->' : '-->'} ${id.replace('-', '_')}`);
  o.push('  classDef ready fill:#d1f2d1,stroke:#2e7d32', '  classDef doing fill:#d6e4ff,stroke:#1e40af', '  classDef decision fill:#fde8c8,stroke:#b45309', '```', '');
  writeFileSync(file, o.join('\n'));
  return file;
}

function genCoverage(ctx: Ctx): string {
  const file = join(DELIVERY, 'COVERAGE.md');
  const cov = coverage(ctx);
  const total = cov.size; const covered = [...cov.values()].filter(v => v.length).length;
  const o: string[] = [GENERATED('generate'), `# Coverage of the ${REQ}`, ''];
  o.push(`**${covered} of ${total}** criteria are traced by at least one task AC. A criterion with no AC is a gap in the plan.`, '');
  o.push('| Group | Criteria | Covered | Epic |', '|---|---|---|---|');
  const cards = new Map<string, Criterion[]>();
  for (const c of ctx.criteria.values()) { if (!cards.has(c.group)) cards.set(c.group, []); cards.get(c.group)!.push(c); }
  const epicOf = (card: string) => [...ctx.epics.values()].filter(e => e.groups.includes(card)).map(e => e.id).join(', ') || '**none**';
  for (const [card, cs] of cards) {
    const n = cs.filter(c => cov.get(c.id)!.length).length;
    o.push(`| ${card} ${esc(cs[0].groupTitle)} | ${cs.length} | ${n === cs.length ? '✅' : n ? '🟡' : '⬜'} ${n}/${cs.length} | ${epicOf(card)} |`);
  }
  o.push('');
  for (const [card, cs] of cards) {
    o.push(`## Group ${card} · ${cs[0].groupTitle}`, '');
    o.push('| Criterion | Text | Covered by |', '|---|---|---|');
    for (const c of cs) o.push(`| ${c.id} | ${esc(c.text)} | ${cov.get(c.id)!.join(', ') || '⬜ gap'} |`);
    o.push('');
  }
  writeFileSync(file, o.join('\n'));
  return file;
}

function genDecisionIndex(ctx: Ctx): string {
  const file = join(DECISIONS_DIR, 'README.md');
  const o: string[] = [GENERATED('generate'), '# Decisions', ''];
  o.push(`One file per decision, in a folder per kind (${Object.keys(CFG.decisions.kinds).join(', ')}). The process is in ${link(DECISIONS_DIR, join(DELIVERY, 'README.md'), 'the delivery README')}.`, '');
  const holds = new Map<string, number>();
  for (const t of ctx.tasks.values()) for (const d of [...t.waitsOn, ...t.placeholders]) holds.set(d, (holds.get(d) ?? 0) + 1);
  for (const status of DECISION_STATUS) {
    const ds = [...ctx.decisions.values()].filter(d => d.status === status);
    if (!ds.length) continue;
    o.push(`## ${status[0].toUpperCase() + status.slice(1)} (${ds.length})`, '');
    o.push('| ID | Title | Kind | Part of | Date | Tasks waiting or with placeholders |', '|---|---|---|---|---|---|');
    for (const d of ds.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))) o.push(`| ${link(DECISIONS_DIR, d.file, d.id)} | ${esc(d.title)} | ${d.kind} | ${d.parent ?? ''} | ${d.date ?? ''} | ${holds.get(d.id) ?? 0} |`);
    o.push('');
  }
  writeFileSync(file, o.join('\n'));
  return file;
}

// ---------- branches: what exists only on a task branch ----------
// Task files are read from this checkout. A task, question or decision added on a branch that is not merged yet is
// invisible here, so its ID could be handed out twice. These helpers read file names (never contents) from every task
// branch and from the remote base branch.

function planRefs(): string[] {
  const out = git(['for-each-ref', '--format=%(refname:short)', `refs/heads/${BRANCH}`, `refs/remotes/${CFG.git.remote}/${BRANCH}`]) ?? '';
  const refs = out.split('\n').filter(Boolean);
  const base = `${CFG.git.remote}/${CFG.git.base}`;
  if (refExists(base)) refs.push(base);
  return refs;
}
let branchIdsCache: { tasks: Map<string, { ref: string; file: string }>; others: Set<string>; epics: Set<string> } | null = null;
function idsOnBranches() {
  if (branchIdsCache) return branchIdsCache;
  const tasks = new Map<string, { ref: string; file: string }>(); const others = new Set<string>(); const epics = new Set<string>();
  const docRe = new RegExp(`^(${DEC_SRC}|${escRe(Q_PREFIX)}-\\d+)-`);
  for (const ref of planRefs()) {
    const out = git(['ls-tree', '-r', '--name-only', ref, '--', `${DELIVERY_REL}/epics`, `${DELIVERY_REL}/questions`, DECISIONS_REL]) ?? '';
    for (const f of out.split('\n').filter(x => x.endsWith('.md'))) {
      const name = basename(f);
      if (f.startsWith(`${DELIVERY_REL}/epics/`)) {
        const folder = f.slice(`${DELIVERY_REL}/epics/`.length).split('/')[0];
        if (name === 'EPIC.md') epics.add(folder);
        const id = f.includes('/plans/') || isMetaFile(f) ? undefined : name.match(TASK_FILE_RE)?.[1];
        if (id && !tasks.has(id)) tasks.set(id, { ref, file: f });
      } else { const id = name.match(docRe)?.[1]; if (id) others.add(id); }
    }
  }
  return (branchIdsCache = { tasks, others, epics });
}
// Tasks that exist on a branch (or on the remote base) and not in this checkout.
const branchOnly = (ctx: Ctx) => [...idsOnBranches().tasks].filter(([id]) => !ctx.tasks.has(id)).map(([id, v]) => ({ id, ref: v.ref, file: v.file })).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
// The status a task has on its own branch: `done` there means it only waits for the merge.
function statusOnBranch(ctx: Ctx, id: string): string | null {
  const w = ctx.states.get(id)?.work; const t = ctx.tasks.get(id);
  if (!w || !t) return null;
  const ref = resolveRef(w.branch);
  const txt = ref ? git(['show', `${ref}:${rel(t.file)}`]) : null;
  if (!txt) return null;
  try { return parseDoc(txt).fm.status ?? null; } catch { return null; }
}

// ---------- inbox: what waits on a person ----------

interface InboxItem { who: string; kind: string; id: string; text: string; holds: number }

function inbox(ctx: Ctx): InboxItem[] {
  const items: InboxItem[] = [];
  const held = new Map(holders(ctx).map(([id, set]) => [id, set.size]));
  for (const q of ctx.questions.values()) if (q.status === 'open') items.push({ who: q.ask || 'team', kind: 'question', id: q.id, text: `${q.title} — answer it (/botsman answer ${q.id})`, holds: held.get(q.id) ?? 0 });
  for (const d of ctx.decisions.values()) {
    if (!['open', 'proposed'].includes(d.status) || !held.has(d.id)) continue;
    const by = [...ctx.tasks.values()].filter(t => t.settles.includes(d.id) && open(t));
    const worker = by.map(t => ctx.states.get(t.id)!).find(s => s.work?.author)?.work?.author;
    items.push({ who: answeredBy(d.kind) ?? (worker ? '@' + worker : 'team'), kind: 'decision', id: d.id, text: `${d.title} [${d.status}]${by.length ? ` — settled by ${by.map(t => t.id).join(', ')}` : ` — decide it (/botsman decide ${d.id})`}`, holds: held.get(d.id)! });
  }
  for (const [id, s] of ctx.states) {
    const t = ctx.tasks.get(id)!;
    if (s.phase === 'review') items.push({ who: 'reviewers', kind: 'review', id, text: `${t.title} — ${claimOf(s)} is ready for review${s.idleDays ? `, quiet for ${s.idleDays} day(s)` : ''}`, holds: downstream(id, ctx.tasks, ctx.deps).size });
    if (s.idle) items.push({ who: s.work?.author ? '@' + s.work.author : t.owner ?? 'holder', kind: 'idle', id, text: `${t.title} — ${claimOf(s)}, no activity for ${s.idleDays} day(s): continue it or hand it over`, holds: downstream(id, ctx.tasks, ctx.deps).size });
    if (t.status === 'todo' && ctx.merged.has(id) && !s.work) items.push({ who: t.owner ?? 'team', kind: 'merged', id, text: `${t.title} — PR #${ctx.merged.get(id)} is merged but the task is not done (/botsman done ${id})`, holds: downstream(id, ctx.tasks, ctx.deps).size });
  }
  for (const e of ctx.epics.values()) {
    const c = epicCounts(ctx, e);
    if (CFG.gates.epic_verification && c.total && c.done === c.total && !e.verified) items.push({ who: 'team', kind: 'verify', id: e.id, text: `${e.title} — every task is done: verify it (/botsman verify ${e.id})`, holds: 0 });
  }
  for (const k of stageKeys()) items.push({ who: 'team', kind: 'staged', id: k, text: 'a breakdown is staged and waits for a yes (botsman stage-list)', holds: 0 });
  return items.sort((a, b) => a.who.localeCompare(b.who) || b.holds - a.holds || a.id.localeCompare(b.id, 'en', { numeric: true }));
}

function cmdInbox(ctx: Ctx, whoArg?: string) {
  const all = inbox(ctx);
  const items = whoArg ? all.filter(i => i.who.toLowerCase().replace(/^@/, '').includes(whoArg.toLowerCase().replace(/^@/, ''))) : all;
  if (JSON_OUT) { emit('inbox', { who: whoArg ?? null, items }); return; }
  if (!items.length) { console.log(whoArg ? `Nothing waits on ${whoArg}.` : 'Nothing waits on a person.'); return; }
  const L: string[] = [];
  for (const who of [...new Set(items.map(i => i.who))]) {
    L.push(`${who}:`);
    for (const i of items.filter(x => x.who === who)) L.push(`  ${i.id}  ${i.text}${i.holds ? `  · holds ${i.holds} task(s)` : ''}`);
  }
  console.log(L.join('\n'));
}

// ---------- evidence: the tests behind finished work, to run again ----------

function cmdEvidence(ctx: Ctx, id: string | undefined): number {
  const epic = id ? ctx.epics.get(id) : undefined;
  const ts = epic ? [...ctx.tasks.values()].filter(t => t.epic === epic.id && t.status === 'done') : [mustTask(ctx, id)];
  const byFile = new Map<string, { refs: string[]; names: string[] }>();
  let other = 0;
  for (const t of ts) for (const a of t.ac) {
    if (a.struck) continue;
    for (const e of a.evidence) {
      const m = e.match(/^test:\s*(\S+)\s*(?:"([^"]*)")?/);
      if (!m || /^https?:/.test(m[1])) { other++; continue; }
      const f = m[1].replace(/[:#].*$/, '');
      if (!byFile.has(f)) byFile.set(f, { refs: [], names: [] });
      byFile.get(f)!.refs.push(`${t.id}/AC${a.n}`);
      if (m[2]) byFile.get(f)!.names.push(m[2]);
    }
  }
  const doRun = args.includes('--run');
  const command = CFG.verify.test_command;
  if (doRun && !command) { console.error('evidence --run needs config verify.test_command, for example "npm test -- {file}". Without it, run the listed test files by hand.'); return 1; }
  const q = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
  const rows = [...byFile].sort().map(([file, v]) => {
    const exists = existsSync(join(ROOT, file));
    let result: 'pass' | 'fail' | 'missing' | 'not run' = exists ? 'not run' : 'missing';
    let output = '';
    if (doRun && exists) {
      const line = command.split('{file}').join(q(file));
      try { execFileSync('sh', ['-c', line], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: CFG.verify.timeout_s * 1000, maxBuffer: 64 * 1024 * 1024 }); result = 'pass'; }
      catch (e: any) { result = 'fail'; output = `${e.stdout ?? ''}${e.stderr ?? ''}`.trim().split('\n').slice(-15).join('\n'); }
    }
    return { file, result, proves: v.refs, tests: [...new Set(v.names)], output };
  });
  const bad = rows.filter(r => r.result === 'fail' || r.result === 'missing');
  if (JSON_OUT) emit('evidence', { scope: epic ? epic.id : ts[0].id, tasks: ts.map(t => t.id), ran: doRun, files: rows, other_evidence: other });
  else {
    const L = [`Evidence of ${epic ? `${epic.id} (${ts.length} done task(s))` : ts[0].id}: ${rows.length} test file(s), ${other} other evidence line(s) (ci, manual, review, doc) that cannot be run again.`];
    for (const r of rows) {
      L.push(`  ${r.result === 'pass' ? '✓' : r.result === 'fail' ? '✖' : r.result === 'missing' ? '✖ missing' : '·'} ${r.file}  — ${r.proves.join(', ')}`);
      if (r.output) L.push(...r.output.split('\n').map(l => '      ' + l));
    }
    if (!doRun && rows.length) L.push('', command ? `Run them again: ${RUN} evidence ${epic ? epic.id : ts[0].id} --run` : 'Set config verify.test_command (for example "npm test -- {file}") to run them again with --run.');
    if (doRun) L.push('', bad.length ? `${bad.length} of ${rows.length} file(s) failed or are missing: finished work regressed.` : `All ${rows.length} file(s) pass.`);
    console.log(L.join('\n'));
  }
  return bad.length ? 1 : 0;
}

// ---------- board: one local HTML page ----------

function boardData(ctx: Ctx) {
  const { ready } = rank(ctx);
  const order = new Map(ready.map((r, i) => [r.id, i]));
  return {
    schema: FORMAT, project: CFG.project.name, generated: nowStamp(), work_source: ctx.workSource, stale_days: CFG.claims.stale_days,
    epics: [...ctx.epics.values()].map(e => ({ id: e.id, title: e.title, discussed: e.discussed, verified: e.verified })),
    tasks: [...ctx.tasks.values()].map(t => ({ ...taskJson(ctx, t), rank: order.get(t.id) ?? null, reasons: ready.find(r => r.id === t.id)?.reasons ?? [], placeholders: t.placeholders })),
    inbox: inbox(ctx), branch_only: branchOnly(ctx),
  };
}

function boardHtml(ctx: Ctx, refresh = 0): string {
  const data = JSON.stringify(boardData(ctx)).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ''}<title>${esc(CFG.project.name || 'botsman')} · board</title>
<style>
:root{--bg:#f4f5f7;--panel:#fff;--ink:#171b22;--dim:#5f6b7c;--faint:#8b95a5;--line:#e1e5eb;--soft:#eef0f4;
  --waiting:#8b95a5;--ready:#1f9d55;--progress:#2f6fed;--review:#8b5cf6;--done:#aab2bf;--warn:#b45309;--warnbg:#fdf3e3;--bad:#c0362c;--badbg:#fdecea;--shadow:0 1px 2px #1018280d}
@media (prefers-color-scheme:dark){:root{--bg:#0f1216;--panel:#181c22;--ink:#e8ebf0;--dim:#9aa4b2;--faint:#6b7585;--line:#262c35;--soft:#1f242c;
  --waiting:#6b7585;--ready:#4cc27d;--progress:#6f9bff;--review:#a78bfa;--done:#4a5361;--warn:#f0b35a;--warnbg:#2b2317;--bad:#ff8a7a;--badbg:#2d1b19;--shadow:none}}
*{box-sizing:border-box}body{margin:0;font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,system-ui,sans-serif;background:var(--bg);color:var(--ink);-webkit-font-smoothing:antialiased}
.mono{font:600 12px/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.01em}
header{display:flex;flex-wrap:wrap;gap:10px 14px;align-items:center;padding:16px 24px 12px}
h1{font-size:18px;font-weight:650;margin:0}h1 span{color:var(--faint);font-weight:400}
.spacer{flex:1}header small{color:var(--faint);font-size:12px}
select,input{font:inherit;font-size:13px;color:inherit;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:6px 10px;outline:none}
select:focus,input:focus{border-color:var(--progress)}
#sum{padding:0 24px 16px;display:grid;gap:14px}
.bar{display:flex;height:8px;border-radius:99px;overflow:hidden;background:var(--soft)}.bar i{display:block;height:100%}
.legend{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:13px;color:var(--dim);margin-top:8px}.legend b{color:var(--ink);font-weight:600}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px}
.epics{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}
.epic{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:10px 12px;cursor:pointer;box-shadow:var(--shadow)}
.epic.on{border-color:var(--progress)}.epic .t{display:flex;justify-content:space-between;gap:8px;margin-bottom:8px;font-weight:550}
.epic .t small{color:var(--faint);font-weight:400;white-space:nowrap}.epic .bar{height:5px}
#attn{padding:0 24px 18px}h2{font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--dim);margin:0 0 10px;display:flex;align-items:center;gap:8px}
h2 .n{background:var(--soft);color:var(--dim);border-radius:99px;padding:1px 8px;font-size:11px;letter-spacing:0}
.attn{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:10px}
.need{background:var(--panel);border:1px solid var(--line);border-left:3px solid var(--warn);border-radius:10px;padding:10px 12px;box-shadow:var(--shadow)}
.need.bad{border-left-color:var(--bad)}.need.info{border-left-color:var(--review)}
.need .k{display:flex;justify-content:space-between;gap:8px;font-size:12px;color:var(--dim);margin-bottom:4px}
.need .k b{color:var(--warn);font-weight:600}.need.bad .k b{color:var(--bad)}.need.info .k b{color:var(--review)}
.need .ti{font-weight:550;margin-bottom:2px}.need .do{font-size:13px;color:var(--dim)}.need code{font:12px ui-monospace,Menlo,monospace;background:var(--soft);border-radius:5px;padding:1px 5px;color:var(--ink)}
main{display:grid;grid-template-columns:repeat(5,minmax(210px,1fr));gap:14px;padding:0 24px 32px;align-items:start;overflow-x:auto}
.col{background:var(--soft);border-radius:12px;padding:10px;min-height:120px}.col h2{margin:2px 4px 10px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin-bottom:8px;cursor:pointer;box-shadow:var(--shadow);transition:border-color .12s,transform .12s}
.card:hover{border-color:var(--progress);transform:translateY(-1px)}.card:last-child{margin-bottom:0}
.card .top{display:flex;justify-content:space-between;align-items:center;gap:8px;color:var(--faint);font-size:12px;margin-bottom:5px}
.card .top .mono{color:var(--dim)}.card .ti{font-weight:550;line-height:1.35}
.card .why{margin-top:7px;font-size:12px;color:var(--dim);display:flex;flex-wrap:wrap;gap:4px 6px;align-items:center}
.chip{display:inline-flex;align-items:center;font-size:11px;font-weight:550;border-radius:6px;padding:2px 7px;background:var(--soft);color:var(--dim);white-space:nowrap}
.chip.bad{background:var(--badbg);color:var(--bad)}.chip.warn{background:var(--warnbg);color:var(--warn)}
.card .foot{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:9px;font-size:12px;color:var(--faint)}
.acs{display:flex;gap:3px;align-items:center}.acs i{width:12px;height:4px;border-radius:2px;background:var(--line)}.acs i.y{background:var(--ready)}
.who{display:inline-flex;align-items:center;gap:6px}.av{width:18px;height:18px;border-radius:50%;background:var(--progress);color:#fff;font-size:10px;font-weight:700;display:inline-flex;align-items:center;justify-content:center}
.col.done .card{opacity:.72;box-shadow:none}.col.done .ti{font-weight:450}
.empty{color:var(--faint);font-size:13px;padding:14px 6px;text-align:center}
dialog{border:1px solid var(--line);border-radius:14px;background:var(--panel);color:var(--ink);max-width:620px;width:92%;padding:22px 24px;box-shadow:0 20px 60px #0004}dialog::backdrop{background:#0b0e1380}
dialog h3{margin:6px 0 4px;font-size:18px}dialog .sub{color:var(--dim);font-size:13px;margin-bottom:16px}
dialog dl{display:grid;grid-template-columns:110px 1fr;gap:7px 14px;margin:0 0 16px;font-size:13px}dialog dt{color:var(--faint)}dialog dd{margin:0}
dialog ul{list-style:none;margin:0 0 16px;padding:0;font-size:13px}dialog li{padding:6px 0;border-top:1px solid var(--line);display:flex;gap:8px}dialog li .m{color:var(--faint)}
button{font:inherit;font-size:13px;color:inherit;background:var(--soft);border:1px solid var(--line);border-radius:8px;padding:6px 14px;cursor:pointer}
</style></head><body>
<header><h1 id="title"></h1><span class="spacer"></span><select id="epic"></select><select id="area"></select><input id="q" placeholder="Search tasks" size="22"><small id="stamp"></small></header>
<div id="sum"></div><div id="attn"></div><main id="cols"></main><dialog id="dlg"></dialog>
<script>
const D=${data};
const $=s=>document.querySelector(s),h=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const COLS=[['waiting','Waiting','Blocked by another task, a decision or a question'],['ready','Ready','Nothing in the way: take one'],['progress','In progress','A branch or a draft pull request exists'],['review','In review','The pull request is open for review'],['done','Done','Merged, with evidence']];
const KIND={question:['Open question','warn','Ask'],decision:['Decision to make','warn','Decides'],idle:['Stalled task','bad','Held by'],review:['Waiting for review','info','For'],merged:['Merged, not closed','bad','Owner'],verify:['Epic to verify','info','For'],staged:['Breakdown to approve','info','For']};
const WHO={team:'the team',holder:'unknown',reviewers:'reviewers'};
const live=D.tasks.filter(t=>t.status!=='dropped'),epicName=Object.fromEntries(D.epics.map(e=>[e.id,e.title]));
$('#title').innerHTML=h(D.project||'botsman')+' <span>board</span>';
$('#stamp').textContent='Updated '+D.generated+' UTC';$('#stamp').title='Work in flight is read from '+D.work_source;
$('#epic').innerHTML='<option value="">All epics</option>'+D.epics.map(e=>'<option value="'+h(e.id)+'">'+h(e.id+' · '+e.title)+'</option>').join('');
$('#area').innerHTML='<option value="">All areas</option>'+[...new Set(live.map(t=>t.area))].sort().map(a=>'<option>'+h(a)+'</option>').join('');
const holder=t=>t.work?(t.work.author?'@'+t.work.author:t.owner||''):'';
const bar=ts=>'<div class="bar">'+['done','review','progress','ready','waiting'].map(k=>{const n=ts.filter(t=>t.phase===k).length;return n?'<i style="flex:'+n+';background:var(--'+k+')" title="'+k+': '+n+'"></i>':''}).join('')+'</div>';
function why(t){const o=[];
  for(const b of t.blockers)o.push(['bad','waits for '+b]);for(const d of t.decisions_open)o.push(['warn','needs decision '+d]);
  for(const q of t.questions_open)o.push(['warn','needs answer '+q]);for(const s of t.stale)o.push(['warn','decision changed: '+s]);
  if(t.work&&t.work.idle)o.push(['bad','no activity for '+t.work.idle_days+' days']);
  if(t.size==='small')o.push(['','small']);if(t.placeholders.length)o.push(['','placeholder: '+t.placeholders.join(', ')]);
  return o.length?'<div class="why">'+o.map(([c,x])=>'<span class="chip '+c+'">'+h(x)+'</span>').join('')+'</div>':''}
function card(t){const who=holder(t),n=t.ac.length,dn=t.ac.filter(a=>a.done).length;
  const acs=n&&(t.phase==='progress'||t.phase==='review')?'<span class="acs" title="'+dn+' of '+n+' acceptance criteria have evidence">'+t.ac.map(a=>'<i class="'+(a.done?'y':'')+'"></i>').join('')+' '+dn+'/'+n+' criteria</span>':'<span></span>';
  const right=who?'<span class="who"><span class="av">'+h(who.replace('@','')[0].toUpperCase())+'</span>'+h(who)+'</span>':t.work&&t.work.pr?'PR #'+t.work.pr:t.work&&t.work.branch?'on a branch':'';
  return '<div class="card" data-id="'+h(t.id)+'"><div class="top"><span class="mono">'+h(t.id)+'</span><span>'+h((epicName[t.epic]||t.epic)+' · '+t.area)+'</span></div><div class="ti">'+h(t.title)+'</div>'+why(t)+(acs!=='<span></span>'||right?'<div class="foot">'+acs+'<span>'+right+'</span></div>':'')+'</div>'}
function need(i){const [label,tone,verb]=KIND[i.kind]||[i.kind,'warn','For'];const cut=i.text.indexOf(' — '),title=cut<0?'':i.text.slice(0,cut);let act=cut<0?i.text:i.text.slice(cut+3);
  const idle=act.match(/^(.*), no activity for (\\d+) day\\(s\\)/);
  act=idle?'No activity for '+idle[2]+' days on <code>'+h(idle[1])+'</code>. Continue it or hand it over.':h(act.charAt(0).toUpperCase()+act.slice(1)).replace(/\\((\\/botsman [^)]+)\\)/,'<code>$1</code>');
  return '<div class="need '+(tone==='warn'?'':tone)+'"><div class="k"><b>'+h(label)+'</b><span>'+(i.holds?'blocks '+i.holds+' task'+(i.holds>1?'s':''):'')+'</span></div><div class="ti"><span class="mono">'+h(i.id)+'</span> '+h(title)+'</div><div class="do">'+act+'</div><div class="do">'+h(verb)+': '+h(WHO[i.who]||i.who)+'</div></div>'}
function draw(){const e=$('#epic').value,a=$('#area').value,q=$('#q').value.toLowerCase();
  const ts=live.filter(t=>(!e||t.epic===e)&&(!a||t.area===a)&&(!q||(t.id+' '+t.title+' '+holder(t)).toLowerCase().includes(q)));
  const cnt=k=>ts.filter(t=>t.phase===k).length;
  let sum='<div>'+bar(ts)+'<div class="legend">'+COLS.slice().reverse().map(([k,name])=>'<span><span class="dot" style="background:var(--'+k+')"></span><b>'+cnt(k)+'</b> '+name.toLowerCase()+'</span>').join('')+'<span>of <b>'+ts.length+'</b> tasks</span></div></div>';
  if(D.epics.length>1)sum+='<div class="epics">'+D.epics.map(x=>{const et=live.filter(t=>t.epic===x.id),dn=et.filter(t=>t.phase==='done').length;return '<div class="epic'+(e===x.id?' on':'')+'" data-epic="'+h(x.id)+'" title="Show only this epic"><div class="t"><span><span class="mono">'+h(x.id)+'</span> '+h(x.title)+'</span><small>'+(et.length?dn+' / '+et.length+' done':'no tasks yet')+'</small></div>'+bar(et)+'</div>'}).join('')+'</div>';
  $('#sum').innerHTML=sum;
  let at='';const extra=D.branch_only.map(b=>'<div class="need info"><div class="k"><b>Only on a branch</b><span></span></div><div class="ti"><span class="mono">'+h(b.id)+'</span></div><div class="do">'+h(b.ref)+': not merged to the base branch yet</div></div>').join('');
  if(D.inbox.length||extra)at='<h2>Needs attention <span class="n">'+(D.inbox.length+D.branch_only.length)+'</span></h2><div class="attn">'+D.inbox.map(need).join('')+extra+'</div>';
  $('#attn').innerHTML=at;
  $('#cols').innerHTML=COLS.map(([k,name,tip])=>{let col=ts.filter(t=>t.phase===k);
    if(k==='ready')col.sort((x,y)=>(x.rank??1e9)-(y.rank??1e9));else if(k==='waiting')col.sort((x,y)=>y.chain-x.chain);
    return '<section class="col '+k+'"><h2 title="'+h(tip)+'"><span class="dot" style="background:var(--'+k+');margin:0"></span>'+name+' <span class="n">'+col.length+'</span></h2>'+(col.map(card).join('')||'<div class="empty">Nothing here</div>')+'</section>'}).join('')}
function show(id){const t=D.tasks.find(x=>x.id===id);if(!t)return;const row=(k,v)=>v&&v.length?'<dt>'+k+'</dt><dd>'+h(Array.isArray(v)?v.join(', '):v)+'</dd>':'';
  const name=(COLS.find(c=>c[0]===t.phase)||[])[1]||t.phase;
  $('#dlg').innerHTML='<span class="mono" style="color:var(--dim)">'+h(t.id)+'</span><h3>'+h(t.title)+'</h3><div class="sub"><span class="dot" style="background:var(--'+h(t.phase)+')"></span>'+h(name+' · '+(epicName[t.epic]||t.epic)+' · '+t.kind+' · '+t.area)+'</div>'+why(t)+'<dl style="margin-top:14px">'+row('Depends on',t.blocked_by)+row('Waits on',t.decisions_open.concat(t.questions_open))+row('Why now',t.reasons)+row('Unblocks',t.chain>1?'a chain of '+(t.chain-1)+' more task(s)':'')+row('Holder',holder(t))+row('Branch',t.work&&t.work.branch)+row('Lane',t.size+(t.needs_plan?', needs a plan':', no plan')+', '+t.min_reviews+' review round(s)')+row('Touches',t.touches)+row('Produces',t.produces)+row('Consumes',t.consumes)+row('File',t.file)+'</dl>'+(t.ac.length?'<ul>'+t.ac.map(a=>'<li><span>'+(a.done?'✓':'○')+'</span><span><b>AC'+a.n+'</b> <span class="m">'+h(a.trace.join(', ')+' · '+a.verify.join(', '))+'</span>'+(a.evidence.length?'<br><span class="m">'+h(a.evidence.join('; '))+'</span>':'')+'</span></li>').join('')+'</ul>':'')+'<button>Close</button>';$('#dlg').showModal()}
document.addEventListener('click',e=>{const c=e.target.closest('.card');if(c)return show(c.dataset.id);
  const ep=e.target.closest('.epic');if(ep){$('#epic').value=$('#epic').value===ep.dataset.epic?'':ep.dataset.epic;return draw()}
  if(e.target===$('#dlg')||e.target.closest('dialog button'))$('#dlg').close()});
for(const id of ['#epic','#area','#q'])$(id).addEventListener('input',draw);
const keep=sessionStorage.getItem('botsman-filter');if(keep){const f=JSON.parse(keep);$('#epic').value=f.e;$('#area').value=f.a;$('#q').value=f.q}
addEventListener('beforeunload',()=>sessionStorage.setItem('botsman-filter',JSON.stringify({e:$('#epic').value,a:$('#area').value,q:$('#q').value})));
draw();
</script></body></html>
`;
}

function cmdBoard() {
  if (JSON_OUT) { emit('board', boardData(load())); return; }
  if (!args.includes('--serve')) {
    const f = join(WORK_DIR, 'board.html');
    mkdirSync(WORK_DIR, { recursive: true });
    writeFileSync(f, boardHtml(load()));
    console.log(`wrote ${rel(f)}\nOpen it in a browser. It is a snapshot: run the command again to refresh it, or use "board --serve" for a page that reads the plan on every load.`);
    return;
  }
  const port = Number(optVal('--port') ?? 4317);
  createServer((req, res) => {
    if (req.url !== '/' && req.url !== '/index.html') { res.writeHead(404).end('not found'); return; }
    problems.length = 0; planCache.clear(); branchIdsCache = null;
    try { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(boardHtml(load(), 60)); }
    catch (e: any) { res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(`botsman board failed: ${e.message}`); }
  }).on('error', (e: any) => { console.error(`board --serve: ${e.message}`); process.exit(1); })
    .listen(port, '127.0.0.1', () => console.log(`Board on http://127.0.0.1:${port} (this machine only; it reads the plan on every load). Ctrl-C stops it.`));
}

// ---------- GitHub Issues: a one-way mirror of the plan (repo → issues) ----------
// One issue per task, carrying the sync label, an epic label and a state label. The repo owns the title, the body,
// those labels and open/closed; comments and anything else people add stay. It talks to GitHub only through `gh`.

function cmdSyncGithub(ctx: Ctx, dry: boolean): number {
  const G = CFG.github;
  if (!G.issues) { console.error('The GitHub Issues mirror is off: set "github": { "issues": true } in .botsman/config.json.'); return 1; }
  const repo = repoUrl();
  const ghw = (a: string[], input?: string): string | null => {
    try { return execFileSync('gh', a, { cwd: ROOT, encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], timeout: 60000, maxBuffer: 64 * 1024 * 1024 }); }
    catch (e: any) { console.error(`gh ${a.slice(0, 3).join(' ')} failed: ${String(e.stderr ?? e.message).trim().split('\n')[0]}`); return null; }
  };
  const listed = ghw(['issue', 'list', '--label', G.label, '--state', 'all', '--limit', '1000', '--json', 'number,title,body,state,labels']);
  if (listed === null) { console.error('Could not list issues: log in with gh auth login, and run inside a GitHub repository.'); return 1; }
  let existing: any[];
  try { existing = JSON.parse(listed); } catch { console.error('gh issue list did not return JSON'); return 1; }
  const byId = new Map<string, any>();
  for (const i of existing) { const m = String(i.body ?? '').match(FOOTER_RE); if (m) byId.set(m[1], { ...i, hash: m[2] }); }
  const stateLabel = (s: State) => `${G.state_prefix}${s.phase === 'progress' ? 'in progress' : s.phase === 'review' ? 'in review' : s.phase}`;
  const owned = (l: string) => l.startsWith(G.state_prefix) || l.startsWith(G.epic_prefix);
  const plan: { id: string; action: string; run: () => boolean }[] = [];
  const wantLabels = new Set<string>([G.label]);
  for (const t of ctx.tasks.values()) {
    const s = ctx.states.get(t.id)!;
    const labels = [G.label, `${G.epic_prefix}${t.epic}`, stateLabel(s)];
    const closed = t.status !== 'todo';
    const title = `${t.id} · ${t.title}`;
    const text = linearIssueBody(ctx, t, repo);
    const h = hash([title, text, labels.join(','), closed ? t.status : 'open'].join('\n'));
    const body = text + footer(t.id, h, 'github');
    const cur = byId.get(t.id);
    byId.delete(t.id);
    if (cur?.hash === h) continue;
    labels.forEach(l => wantLabels.add(l));
    if (!cur) {
      if (t.status === 'dropped') continue;   // never open an issue for work that was dropped before the mirror saw it
      plan.push({ id: t.id, action: `create${closed ? ' and close' : ''}`, run: () => {
        const url = ghw(['issue', 'create', '--title', title, '--body-file', '-', ...labels.flatMap(l => ['--label', l])], body);
        if (url === null) return false;
        return !closed || ghw(['issue', 'close', url.trim().split('\n').pop()!, '--reason', 'completed']) !== null;
      } });
      continue;
    }
    const has: string[] = (cur.labels ?? []).map((l: any) => l.name);
    const drop = has.filter(l => owned(l) && !labels.includes(l));
    const isClosed = String(cur.state).toUpperCase() === 'CLOSED';
    plan.push({ id: t.id, action: `update #${cur.number}${closed && !isClosed ? ', close' : !closed && isClosed ? ', reopen' : ''}`, run: () => {
      const n = String(cur.number);
      if (ghw(['issue', 'edit', n, '--title', title, '--body-file', '-', ...labels.flatMap(l => ['--add-label', l]), ...drop.flatMap(l => ['--remove-label', l])], body) === null) return false;
      if (closed && !isClosed) return ghw(['issue', 'close', n, '--reason', t.status === 'done' ? 'completed' : 'not planned']) !== null;
      if (!closed && isClosed) return ghw(['issue', 'reopen', n]) !== null;
      return true;
    } });
  }
  for (const [id, cur] of byId) if (String(cur.state).toUpperCase() !== 'CLOSED') plan.push({ id, action: `close #${cur.number} (the task left the repo)`, run: () => ghw(['issue', 'close', String(cur.number), '--reason', 'not planned']) !== null });
  if (!plan.length) { console.log(`GitHub issues are up to date (${ctx.tasks.size} task(s)).`); return 0; }
  if (dry) { console.log(`Would change ${plan.length} issue(s):`); for (const p of plan) console.log(`  ${p.id}  ${p.action}`); return 0; }
  for (const l of wantLabels) ghw(['label', 'create', l, '--force', '--color', l === G.label ? '5319e7' : l.startsWith(G.epic_prefix) ? '0e8a16' : 'c5def5']);
  let failed = 0;
  for (const p of plan) { const ok = p.run(); console.log(`  ${ok ? '✓' : '✖'} ${p.id}  ${p.action}`); if (!ok) failed++; }
  console.log(`${plan.length - failed} of ${plan.length} issue(s) synced.`);
  return failed ? 1 : 0;
}

// ---------- regatta: several candidates for one task, compared by the same checks ----------
// An optional replacement for the implement step of a build. The script owns everything that must not depend on an
// agent's word: the baseline, the worktrees, the environment of the checks, their results, and the move of the chosen
// commits onto the task branch. The skill starts the agents. State is local, in .botsman/work/<TASK>/regatta/<run>/.

class Stop extends Error {}   // a reason to stop that the person should read; nothing is half done unless it says so

// ----- the "## Regatta" section of a plan -----

interface RCheck { name: string; kind: 'test' | 'check' | 'hidden' | 'compare'; run: string; path: string | null; acs: number[]; baseline: 'passes' | 'fails'; reason: string }
interface RMetric { name: string; unit: string; better: 'lower' | 'higher'; matters: number; run: string }
interface RSpec { exists: boolean; open: string[]; fixed: string[]; checks: RCheck[]; judge: { acs: number[]; what: string }[]; protect: string[]; metric: RMetric | null; errors: string[] }

// "./a/b/" and "a/b" are the same path. Git only knows the second.
const tidyPath = (p: string) => posix.normalize(p.trim()).replace(/\/+$/, '');
const shq = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;

function regattaSpec(t: Task): RSpec {
  const out: RSpec = { exists: false, open: [], fixed: [], checks: [], judge: [], protect: [], metric: null, errors: [] };
  const no = (m: string) => out.errors.push(`plan, ## Regatta: ${m}`);
  const text = planOf(t).exists ? section(parseDoc(readFileSync(planPath(t), 'utf8')).body.replace(/<!--[\s\S]*?-->/g, ''), 'Regatta') : null;
  if (text === null) { out.errors.push('the plan has no "## Regatta" section: it says what is open, what is fixed and how the candidates are checked'); return out; }
  out.exists = true;
  const known = new Set(t.ac.filter(a => !a.struck).map(a => a.n));
  const acsOf = (s: string) => [...s.matchAll(/AC(\d+)/g)].map(m => Number(m[1]));
  // An indented line goes on with the one before it. Nothing is skipped: a line that is not read would protect nothing.
  const rows: string[] = [], holds: { line: string; by: string[] }[] = [];
  for (const l of text.split('\n').filter(x => x.trim())) if (/^\s/.test(l) && rows.length) rows[rows.length - 1] += ` ${l.trim()}`; else rows.push(l.trimEnd());
  for (const line of rows) {
    const m = line.match(/^[-*] \*\*([^*:]+):\*\*\s+(.+)$/);
    if (!m) { no(`cannot read "${line}". Every line starts with "- **Open:**", Fixed, Test, Check, Hidden, Compare, Judge, Metric or Protect`); continue; }
    const key = m[1].toLowerCase(), rest = m[2].trim();
    if (key === 'open') { out.open.push(rest); continue; }
    if (key === 'fixed') {
      const held = rest.match(/^(.*\S)\s+·\s+held by\s+(.+)$/);
      if (!held) { no(`"${line}": a promise nobody checks gets broken. Say what holds it: "… · held by \`name of a Test, Check, Hidden or Compare line\`", or "… · held by the evaluator"`); continue; }
      out.fixed.push(rest); holds.push({ line, by: held[2].split(',').map(x => x.trim().replace(/^`(.*)`$/, '$1')) });
      continue;
    }
    // Pieces between " · ", with `code` and "quotes" kept whole.
    const parts = (rest.match(/(?:`[^`]*`|"[^"]*"|[^·`"])+/g) ?? []).map(x => x.trim()).filter(Boolean);
    const code = parts.filter(x => /^`[^`]+`$/.test(x)).map(x => x.slice(1, -1));
    const plain = parts.filter(x => !/^`[^`]+`$/.test(x));
    if (key === 'protect') { if (code.length && !plain.length) out.protect.push(...code.map(tidyPath)); else no(`"${line}" must be "- **Protect:** \`path\`"`); continue; }
    if (key === 'judge') {
      const acs = /^AC\d+(\s*,\s*AC\d+)*$/.test(plain[0] ?? '') ? acsOf(plain[0]) : [];
      if (!acs.length || !plain[1]) no(`"${line}" must be "- **Judge:** AC3 · what the evaluator looks at"`);
      else out.judge.push({ acs, what: plain.slice(1).join(' · ') });
      continue;
    }
    if (key === 'metric') {
      const better = plain[2]?.match(/^(lower|higher) is better$/)?.[1] as RMetric['better'] | undefined;
      const matters = plain[3]?.match(/^matters from (\d+(?:\.\d+)?)\s?%$/)?.[1];
      if (plain.length !== 4 || code.length !== 1 || !better || !matters) no(`"${line}" must be "- **Metric:** p95 latency · ms · lower is better · matters from 10% · \`command\`". The last line the command prints must be the number, and a smaller difference than that decides nothing`);
      else if (out.metric) no('only one metric');
      else if (better === 'lower' && Number(matters) >= 100) no(`"${line}": nothing gets 100% lower. Say from which share of today's value a difference matters, such as 10%`);
      else out.metric = { name: plain[0], unit: plain[1], better, matters: Number(matters), run: code[0] };
      continue;
    }
    if (key !== 'test' && key !== 'check' && key !== 'hidden' && key !== 'compare') { no(`unknown line "${m[1]}": use Open, Fixed, Test, Check, Hidden, Compare, Judge, Metric or Protect`); continue; }
    const name = key === 'test' ? code[0] ?? '' : plain.shift() ?? '';
    if (key === 'compare') {
      if (!/^[\w.-]+$/.test(name) || plain.length || code.length !== 1) no(`"${line}" must be "- **Compare:** name · \`command\`": it prints the same answers for the same inputs, and the script shows where a candidate answers differently from today's code`);
      else if (out.checks.some(c => c.name === name)) no(`${name} is there twice`);
      else out.checks.push({ name, kind: 'compare', run: code[0], path: null, acs: [], baseline: 'passes', reason: '' });
      continue;
    }
    const acs = plain.filter(x => /^AC\d+(\s*,\s*AC\d+)*$/.test(x)).flatMap(acsOf);
    const base = plain.map(x => x.match(/^baseline (passes|fails)(?::\s*"([^"]+)")?$/)).find(Boolean);
    const extra = plain.filter(x => !/^AC\d+(\s*,\s*AC\d+)*$/.test(x) && !/^baseline (passes|fails)(?::\s*"[^"]+")?$/.test(x));
    if (!name || extra.length || code.length > 1) { no(`cannot read "${line}"${extra.length ? ` (at "${extra[0]}")` : ''}`); continue; }
    if (!base) { no(`${name}: say what it does on the baseline, "baseline passes" (it guards behaviour that must stay) or "baseline fails: \\"part of the message\\"" (it proves something new)`); continue; }
    if (base[1] === 'fails' && !base[2]) { no(`${name}: "baseline fails" needs the reason, as a part of the message the failure prints: baseline fails: "…"`); continue; }
    let run = '', path: string | null = null;
    if (key === 'test') {
      path = tidyPath(name);
      if (Object.hasOwn(CFG.regatta.checks, name)) { no(`${name} is also the name of a check of the config (regatta.checks). Give the test file another name`); continue; }
      if (!CFG.verify.test_command.includes('{file}')) { no(`${name}: a Test line runs through config verify.test_command, for example "npm test -- {file}". Set it, or write a Check line with its command`); continue; }
      run = CFG.verify.test_command.split('{file}').join(shq(path));
    } else {
      if (!/^[\w.-]+$/.test(name) || name === 'setup') { no(`"${name}" is not a check name (letters, digits, "-", "_", "."; not "setup")`); continue; }
      const own = key === 'check' && Object.hasOwn(CFG.regatta.checks, name) ? CFG.regatta.checks[name] : '';
      if (key === 'hidden' && Object.hasOwn(CFG.regatta.checks, name)) { no(`${name} is also the name of a check of the config (regatta.checks). Give the hidden one another name`); continue; }
      if (own && code[0] && code[0].trim() !== own.trim()) { no(`${name} is a check of the config (regatta.checks), which every candidate has to pass, so a plan cannot give it another command. Leave the command out, or give yours another name`); continue; }
      run = own || (code[0] ?? '');
      if (!run) { no(`${name}: no command here and none in config regatta.checks.${name}`); continue; }
    }
    if (out.checks.some(c => c.name === name)) { no(`${name} is there twice`); continue; }
    out.checks.push({ name, kind: key, run, path, acs, baseline: base[1] as RCheck['baseline'], reason: base[2] ?? '' });
  }
  // The project's own checks hold for every candidate, and on the baseline unless the plan says otherwise.
  for (const [name, run] of Object.entries(CFG.regatta.checks)) if (run && !out.checks.some(c => c.name === name)) out.checks.push({ name, kind: 'check', run, path: null, acs: [], baseline: 'passes', reason: '' });
  for (const h of holds) for (const b of h.by) if (b !== 'the evaluator' && !out.checks.some(c => c.name === b)) no(`"${h.line}": "${b}" is no Test, Check, Hidden or Compare line of this section and no check of the config`);
  // Hidden ones run last, because their files are laid over the copy of a candidate.
  out.checks.sort((a, b) => Number(a.kind === 'hidden') - Number(b.kind === 'hidden'));
  if (!out.open.length) no('no "- **Open:** …" line. Without a choice to make, the candidates would build the same thing: use a normal build');
  if (!out.checks.length) no('no Test and no Check line, so nothing would tell a working candidate from a broken one');
  const named = [...out.checks.flatMap(c => c.acs), ...out.judge.flatMap(j => j.acs)];
  for (const n of new Set(named)) if (!known.has(n)) no(`AC${n} is not a criterion of ${t.id}`);
  const missing = [...known].filter(n => !named.includes(n));
  if (missing.length) no(`${missing.map(n => 'AC' + n).join(', ')}: no Test or Check line proves it and no Judge line leaves it to the evaluator`);
  return out;
}

// ----- what the checks share -----

const PLACEHOLDER = /\{(?:lane|slot|port(?:\+\d)?)\}/;
function resourceProblems(rs: Resource[] | null): string[] {
  if (rs === null) return ['config regatta.resources is not set. A worktree separates files only: list the databases, caches, ports and outside services the checks use, or set [] when they use none'];
  if (!Array.isArray(rs)) return ['config regatta.resources must be a list'];
  const out: string[] = [];
  for (const r of rs) {
    const at = `config regatta.resources, "${r?.name ?? '?'}"`;
    if (!r?.name) { out.push(`${at}: a resource needs a name`); continue; }
    const values = Object.values(r.env ?? {}).map(String);
    const separate = values.filter(v => PLACEHOLDER.test(v));
    if (r.exclusive) { if (!r.up) out.push(`${at}: an exclusive resource is reused by one candidate after another, so it needs "up", the command that puts it back to a clean state`); continue; }
    if (!separate.length) { out.push(`${at}: every candidate would get the same one. Put {lane}, {slot} or {port} in one of its env values, or mark it "exclusive": true`); continue; }
    if (separate.some(v => /\{(lane|slot)\}/.test(v)) && !r.up) out.push(`${at}: needs "up", the command that creates it empty for a candidate (and usually "down", which removes it)`);
  }
  return out;
}

// ----- git, for commands that write -----
// The rest of the script only reads git. These calls report errors instead of hiding them, and ignore a git environment
// inherited from a hook.

const GIT_ENV: NodeJS.ProcessEnv = { ...process.env, GIT_LITERAL_PATHSPECS: '1' };
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_PREFIX']) delete GIT_ENV[k];
// In a worktree of a run, git may not look further up: a copy that lost its .git file would otherwise mean the person's
// own checkout around it.
// No housekeeping on the side either: "gc" also forgets worktrees of other work whose folder is away.
// And no helper of the person's config that answers for the files: it may be behind, or not there for a copy.
const QUIET = ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-c', 'core.fsmonitor=false'];
function gitTry(a: string[], cwd = ROOT, env: NodeJS.ProcessEnv = {}): { ok: boolean; out: string; err: string } {
  const r = spawnSync('git', [...QUIET, ...a], { cwd, env: { ...GIT_ENV, ...(cwd === ROOT ? {} : { GIT_CEILING_DIRECTORIES: dirname(cwd) }), ...env }, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return { ok: r.status === 0, out: r.stdout ?? '', err: (r.stderr ?? '').trim() || r.error?.message || '' };
}
function gitDo(a: string[], cwd = ROOT, env: NodeJS.ProcessEnv = {}): string {
  const r = gitTry(a, cwd, env);
  if (!r.ok) throw new Stop(`git ${a.slice(0, 2).join(' ')} failed: ${r.err || 'no message'}`);
  return r.out;
}
const nul = (s: string) => s.split('\0').filter(Boolean);
const headOf = (cwd = ROOT) => gitDo(['rev-parse', 'HEAD'], cwd).trim();
const shaOf = (ref: string) => { const r = gitTry(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]); return r.ok ? r.out.trim() : null; };
const isAncestor = (a: string, b: string) => gitTry(['merge-base', '--is-ancestor', a, b]).ok;
// Where the project is inside its repository: "" at the top, "apps/shop/" in a folder of it. Git names files from the top
// of the repository. Here they are named from the project, like in the plan, so a file beside it is "../../x".
let prefix: string | null = null;
const projectPrefix = () => (prefix ??= gitDo(['rev-parse', '--show-prefix']).replace(/\n$/, ''));
const here = (f: string) => (projectPrefix() ? posix.relative(projectPrefix(), f) : f);
const has = (rev: string, f: string) => gitTry(['cat-file', '-e', `${rev}:./${f}`]).ok;
const changedFiles = (a: string, b: string) => nul(gitDo(['diff', '--name-only', '--no-renames', '-z', a, b])).map(here);
const removedFiles = (a: string, b: string) => nul(gitDo(['diff', '--name-only', '--no-renames', '--diff-filter=D', '-z', a, b])).map(here);
const short = (sha: string | null | undefined) => (sha ? sha.slice(0, 9) : '—');
function dirty(cwd = ROOT): { tracked: string[]; untracked: string[] } {
  const rows = nul(gitDo(['status', '--porcelain=v1', '-z', '-uall', '--no-renames'], cwd));
  return { tracked: rows.filter(r => !r.startsWith('??')).map(r => here(r.slice(3))), untracked: rows.filter(r => r.startsWith('??')).map(r => here(r.slice(3))) };
}
// A git operation the person started in this checkout and has not finished.
function unfinishedGit(): string | null {
  for (const [f, what] of [['CHERRY_PICK_HEAD', 'a cherry-pick'], ['MERGE_HEAD', 'a merge'], ['REVERT_HEAD', 'a revert'], ['rebase-merge', 'a rebase'], ['rebase-apply', 'a rebase'], ['sequencer', 'a cherry-pick or revert of several commits']] as const) {
    if (existsSync(resolve(ROOT, gitDo(['rev-parse', '--git-path', f]).trim()))) return what;
  }
  return null;
}

// ----- a run on disk -----

type RunStatus = 'pending' | 'running' | 'evaluating' | 'passed' | 'failed' | 'cancelled' | 'adopted' | 'done';   // done: a round of ideas
type CandStatus = 'pending' | 'running' | 'evaluating' | 'passed' | 'failed' | 'timed_out' | 'cancelled' | 'adopted';
interface Result { name: string; differs?: number; acs: number[]; pass: boolean; code: number | null; timed_out: boolean; ms: number; log: string }
interface Cand {
  id: string; slot: number; branch: string; focus: string | null; status: CandStatus; attempts: number; turn: number; started_at: string | null; deadline: string | null;
  commit: string | null; settled_at: string | null; model: string | null; usage: string | null; reasons: string[]; notes: string[]; files: string[];
  rulings: { text: string; architectural: boolean }[]; late: number; raised: boolean;
  checks: Result[] | null; samples: number[] | null; agent: string | null; trouble: string; beyond?: string[]; concerns?: string[]; judged: Record<string, { pass: boolean; why: string }>; findings: { severity: string; where: string; what: string }[]; summary: string;
}
interface Settings { parallel: number; timeout_s: number; setup: string; check_timeout_s: number; samples: number; protected: string[]; resources: Resource[]; env: Record<string, string>; pass_env: string[]; port_base: number; slot_base: number; tag: string }
// Written before each step of `adopt`, so a run that was cut off can be picked up where it stopped.
interface Adoption { candidate: string; by: string; words: string; at: string; from: string; source: string; commits: number; result: string | null; phase: 'preparing' | 'built' | 'moving' | 'moved' | 'recorded' }
interface Run {
  schema: number; task: string; run: string; uid: string; status: RunStatus; outcome: 'WINNER' | 'TIE' | 'NO_WINNER' | null; recommended: string | null; tied: string[]; why: string;
  created_at: string; updated_at: string; branch: string; baseline: string; versions: { plan: string; task: string }; approval: Approval; host: string;
  settings: Settings; checks: RCheck[]; acs: { n: number; text: string; verify: string[] }[]; judge: RSpec['judge']; metric: RMetric | null; open: string[]; fixed: string[]; protect: string[]; plan_files: string[]; untracked: string[];
  baseline_checks: Result[] | null; baseline_samples: number[] | null; candidates: Cand[]; adoption: Adoption | null; alerts: string[];
  started: boolean; raised: boolean; logged: string[];   // candidates were placed; the resources of the checks may exist; entries the ledger got
}

const runsDir = (task: string) => join(WORK_DIR, task, 'regatta');
const runDir = (r: Run) => join(runsDir(r.task), r.run);
const treeOf = (r: Run, name: string) => join(runDir(r), 'worktrees', name);
const homeOf = (r: Run, name: string) => resolve(treeOf(r, name), projectPrefix() || '.');   // the project inside a worktree
const markOf = (r: Run, name: string) => join(runDir(r), 'ready', name);   // written when a worktree is complete
const label = (c: Cand) => c.id.toUpperCase();
const ref = (r: Run, c: Cand) => `${r.run}/${label(c)}`;   // how a command names it: an agent of an old run must not reach a new one
// "r1" is a name on this machine only: another clone may have an r1 of its own, and its ledger arrives with a merge. So an
// entry in the ledger carries the id of its run, and only an entry with this id is this run's.
const signed = (r: Run) => ` · run ${r.uid}`;
const inLedger = (r: Run, plan: string, entry: string) => plan.split('\n').some(l => l.includes(` · regatta ${r.run} · ${entry}`) && l.trimEnd().endsWith(signed(r)));
const settled = (c: Cand) => !['pending', 'running'].includes(c.status);
const eligible = (r: Run) => r.candidates.filter(c => c.status === 'passed' || c.status === 'adopted');
const runNames = (task: string) => (existsSync(runsDir(task)) ? readdirSync(runsDir(task)).filter(n => /^r\d+$/.test(n) && existsSync(join(runsDir(task), n, 'manifest.json'))).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))) : []);
const readRun = (task: string, name: string): Run => JSON.parse(readFileSync(join(runsDir(task), name, 'manifest.json'), 'utf8'));
const lastRun = (task: string): Run | null => { const n = runNames(task).at(-1); return n ? readRun(task, n) : null; };
const isOpen = (r: Run) => ['pending', 'running', 'evaluating', 'passed'].includes(r.status) || (!!r.adoption && r.adoption.phase !== 'recorded');
// In one step, so a reader never sees half a file.
function put(f: string, text: string) {
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(`${f}.tmp`, text, { flush: true });
  renameSync(`${f}.tmp`, f);
}
function saveRun(r: Run) {
  r.updated_at = new Date().toISOString();
  put(join(runDir(r), 'manifest.json'), JSON.stringify(r, null, 2) + '\n');
}
function openRuns(): Run[] {
  if (!existsSync(WORK_DIR)) return [];
  return readdirSync(WORK_DIR).filter(id => TASK_RE.test(id)).flatMap(id => { try { const r = lastRun(id); return r && isOpen(r) ? [r] : []; } catch { return []; } });
}
// Worktrees that may hold the only copy of a candidate's work.
function candidateTrees(): string[] {
  if (!existsSync(WORK_DIR)) return [];
  return readdirSync(WORK_DIR).flatMap(id => runNames(id).flatMap(n => { const d = join(runsDir(id), n, 'worktrees'); return existsSync(d) ? readdirSync(d).filter(x => /^c\d+$/.test(x)).map(x => join(d, x)) : []; }));
}

// How often a taken lock is looked at again, 20 times a second. The commands that `regatta run` calls wait for each other.
const PATIENCE = process.env.BOTSMAN_PATIENT ? 20 * 3600 : 100;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e: any) { return e.code === 'EPERM'; } };
const lockHolder = (f: string) => { try { return Number(readFileSync(f, 'utf8')) || 0; } catch { return 0; } };
// The lock names its process, so the lock of a process that died does not block the next one.
function takeLock(f: string, busy: (pid: number) => string): () => void {
  mkdirSync(dirname(f), { recursive: true });
  for (let i = 0; ; i++) {
    try { writeFileSync(f, String(process.pid), { flag: 'wx' }); break; } catch (e: any) { if (e.code !== 'EEXIST') throw e; }
    if (!existsSync(f)) continue;
    const pid = lockHolder(f);
    if (pid && !alive(pid)) {
      const mine = `${f}.${process.pid}`;
      try { renameSync(f, mine); } catch { continue; }
      if (lockHolder(mine) === pid) rmSync(mine, { force: true }); else if (!existsSync(f)) renameSync(mine, f);
      continue;
    }
    if (i > PATIENCE) throw new Stop(busy(pid));
    sleep(50);
  }
  return () => { if (lockHolder(f) === process.pid) rmSync(f, { force: true }); };
}
const taskLock = (task: string) => join(runsDir(task), 'lock');
// One writer per task.
function lockRuns(task: string) {
  const f = taskLock(task);
  process.on('exit', takeLock(f, pid => `another "botsman regatta" command is working on ${task}${pid ? ` (process ${pid})` : ''}. Wait for it, or remove ${rel(f)} if none is running`));
}

// Runs that are open at the same time on this machine, also in different checkouts, must not meet on a port or a {slot}, and
// must take turns on an exclusive resource. Notes say who has what. A note names the manifest of its run, and that one says
// whether the run is open and the resource in use, so a note nobody took away does no harm. The notes are in /tmp and not in
// TMPDIR: that one differs between shells, and two runs would not see each other.
const BLOCK = 10, MOST = BLOCK - 2;
const manifestOf = (r: Run) => join(runDir(r), 'manifest.json');
const rootOf = (manifest: string) => resolve(manifest, '../../../../../..');
const REGISTRY = join(process.platform === 'win32' ? tmpdir() : '/tmp', `botsman-${userInfo().uid}`);
function registry<T>(work: (dir: string) => T): T {
  const dir = REGISTRY;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Everybody can write to /tmp, so the folder may be somebody else's, or a link.
    const is = lstatSync(dir);
    if (!is.isDirectory() || (process.platform !== 'win32' && is.uid !== userInfo().uid)) throw new Stop(`${dir} is not a folder of yours, so nobody can trust what it says about ports and resources. Look at it, and remove it or have it removed`);
    writeFileSync(join(dir, 'README'), 'Open Regattas of botsman note here which ports, slots and exclusive resources they use. Safe to delete when none is open.\n');
  } catch (e: any) {
    if (e instanceof Stop) throw e;
    throw new Stop(`cannot write to ${dir} (${e.code}). Open Regattas on this machine note there which ports and resources they use: allow this command to write to it`);
  }
  const free = takeLock(join(dir, 'lock'), () => `could not reserve ports and resources: remove ${join(dir, 'lock')} if no other botsman command is running`);
  try { return work(dir); } finally { free(); }
}
const anyRaised = (r: Run) => r.raised || r.candidates.some(c => c.raised);
// A block of 10 slots and their 100 ports. Two runs may count their ports from different places (regatta.port_base), so
// both are compared: the slots, and the ports as numbers.
function lease(r: Run) {
  const s = r.settings, mine = manifestOf(r);
  registry(dir => {
    const others: { slot: number; port: number }[] = [];
    for (const f of readdirSync(dir).filter(x => x.startsWith('run-'))) {
      const at = readFileSync(join(dir, f), 'utf8');
      if (at === mine) continue;
      try { const o: Run = JSON.parse(readFileSync(at, 'utf8')); if (isOpen(o) || anyRaised(o)) { others.push({ slot: o.settings.slot_base, port: o.settings.port_base + o.settings.slot_base * 10 }); continue; } } catch { /* that checkout is gone */ }
      rmSync(join(dir, f), { force: true });
    }
    const free = (slot: number) => !others.some(o => o.slot === slot || Math.abs(o.port - (s.port_base + slot * 10)) < BLOCK * 10);
    if (s.slot_base < 0 || !free(s.slot_base)) {
      if (anyRaised(r)) throw new Stop(`another open Regatta took the slots and ports of ${r.run} meanwhile. Settle the candidates that are running, then go on`);
      let slot = 0;
      while (!free(slot)) slot += BLOCK;
      if (s.port_base + (slot + BLOCK) * 10 > 65536) throw new Stop(`no free ports from ${s.port_base} up (config regatta.port_base): too many Regattas are open on this machine`);
      s.slot_base = slot; saveRun(r);
    }
    writeFileSync(join(dir, `run-${digest(mine)}`), mine);
  });
}
// An exclusive resource goes by its name, on the whole machine. It is taken before "down" and "up" touch it, and it is in use
// as long as the manifest of the holder says so, or the command that took it runs. A command that holds one touches its note
// every few seconds; an old note is one of a command that ended, and its process number may be somebody else's now.
interface Hold { manifest: string; who: string; pid: number }
const holdFile = (dir: string, x: Resource) => join(dir, `use-${digest(x.name.trim().toLowerCase())}`);
function inUse(h: Hold, file: string): Run | null {
  try {
    const o: Run = JSON.parse(readFileSync(h.manifest, 'utf8'));
    const raised = h.who === 'check' ? o.raised : o.candidates.find(c => c.id === h.who)?.raised;
    return raised || (h.pid !== process.pid && alive(h.pid) && Date.now() - statSync(file).mtimeMs < 60_000) ? o : null;
  } catch { return null; }
}
function holderOf(r: Run, who: string, file: string): { h: Hold; run: Run } | null {
  let h: Hold;
  try { h = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  if (h.manifest === manifestOf(r) && h.who === who) return null;
  const run = inUse(h, file);
  return run && { h, run };
}
const taken = new Set<string>();
function reserve(r: Run, who: string) {
  lease(r);
  const only = r.settings.resources.filter(x => x.exclusive);
  if (only.length) registry(dir => {
    for (const x of only) {
      const o = holderOf(r, who, holdFile(dir, x));
      if (o) throw new Stop(`"${x.name}" is in use by ${o.run.run} of ${o.run.task} in ${rootOf(o.h.manifest)} (${o.h.who === 'check' ? 'its checks' : o.h.who.toUpperCase()}). It is exclusive: wait until that is done, or settle or cancel it there. If a command was cut off there, "${RUN} regatta resume ${o.run.task}" in that folder gives it back`);
    }
    if (!taken.size) {
      setInterval(() => { for (const f of taken) try { utimesSync(f, new Date(), new Date()); } catch { /* given back */ } }, 5000).unref();
      process.on('exit', () => { for (const f of taken) try { const h: Hold = JSON.parse(readFileSync(f, 'utf8')); if (h.pid === process.pid && !inUse(h, f)) rmSync(f, { force: true }); } catch { /* somebody else has it now */ } });
    }
    for (const x of only) { writeFileSync(holdFile(dir, x), JSON.stringify({ manifest: manifestOf(r), who, pid: process.pid } satisfies Hold)); taken.add(holdFile(dir, x)); }
  });
}
// After the manifest says that it is not in use any more. The checks keep theirs until their command ends, so that nobody gets
// in between two rounds.
function giveBack(r: Run, who: string) {
  if (r.settings.resources.some(x => x.exclusive)) registry(dir => {
    for (const x of r.settings.resources.filter(y => y.exclusive)) try {
      const h: Hold = JSON.parse(readFileSync(holdFile(dir, x), 'utf8'));
      if (h.manifest === manifestOf(r) && h.who === who) { rmSync(holdFile(dir, x), { force: true }); taken.delete(holdFile(dir, x)); }
    } catch { /* no note */ }
  });
}
// "down" of an exclusive resource would pull it away from a run that has it by now.
const notOurs = (r: Run, who: string, x: Resource) => !!x.exclusive && !!registry(dir => holderOf(r, who, holdFile(dir, x)));

// ----- running a command: its own process group, a time limit, a fixed environment -----

interface Ran { code: number | null; ms: number; timedOut: boolean; out: string; stdout: string }
const groups = new Set<number>();
const killGroup = (pid: number) => { try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ } };
let signals = false;
// Everything the command started ends with it, also what it left in the background, so nothing of one candidate is still
// running while the next one is checked. The first line covers the case where this script is killed: the pipe on
// descriptor 3 closes with it, and the group ends itself. It is a child of a child, so that a "wait" in the command does
// not wait for it.
const LIFELINE = '( (read _ <&3; kill -9 0) 2>/dev/null & )\nexec 3<&-\n';
// A coding agent gives its commands process groups of their own, so ending its group is not enough: a server it started would
// live on. So the script looks twice a second which processes came from it. A number counts only together with the moment
// the process started, because the system uses numbers again.
interface Proc { pid: number; parent: number; group: number; since: string }
const processes = (): Proc[] => (process.platform === 'win32' ? '' : spawnSync('ps', ['-axo', 'pid=,ppid=,pgid=,lstart='], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).stdout ?? '')
  .split('\n').flatMap(l => { const m = l.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*?)\s*$/); return m ? [{ pid: Number(m[1]), parent: Number(m[2]), group: Number(m[3]), since: m[4] }] : []; });
const end1 = (pid: number) => { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } };
interface Follower { look: () => Proc[]; end: () => void }
const followers = new Set<Follower>();
function follow(root: number): Follower {
  const known = new Map<number, string>();
  let last = new Set([root]);   // the groups of the look before
  const look = () => {
    const all = processes();
    if (!known.has(root)) { const x = all.find(q => q.pid === root); if (x) known.set(root, x.since); }
    const ours = new Set(all.filter(q => known.get(q.pid) === q.since)), pids = new Set([...ours].map(q => q.pid)), theirs = new Set([...last, ...[...ours].map(q => q.group)]);
    for (let n = -1; n !== ours.size;) {
      n = ours.size;
      for (const q of all) if (!ours.has(q) && q.pid !== process.pid && (pids.has(q.parent) || theirs.has(q.group))) { ours.add(q); pids.add(q.pid); theirs.add(q.group); known.set(q.pid, q.since); }
    }
    last = new Set([...ours].map(q => q.group));
    return [...ours];
  };
  const f = { look, end: () => { for (let i = 0; i < 5; i++) { const left = look(); if (!left.length) break; for (const q of left) end1(q.pid); sleep(20); } } };
  look();
  return f;
}
// When the script itself was killed, nobody followed its agents any more. Theirs is what started since then, lost its parent
// and works in the folder.
function sweep(dir: string, since: string | null) {
  if (!since || !existsSync(dir) || process.platform === 'win32') return;
  const at = realpathSync(dir), here = (f: string) => f === at || f.startsWith(at + sep), found: number[] = [];
  if (process.platform === 'linux') for (const n of readdirSync('/proc').filter(x => /^\d+$/.test(x))) { try { if (here(readlinkSync(`/proc/${n}/cwd`))) found.push(Number(n)); } catch { /* not ours */ } }
  else { let pid = 0; for (const l of (spawnSync('lsof', ['-w', '-a', '-d', 'cwd', '-u', String(userInfo().uid), '-Fpn'], { encoding: 'utf8', timeout: 20_000 }).stdout ?? '').split('\n')) { if (l[0] === 'p') pid = Number(l.slice(1)); else if (l[0] === 'n' && here(l.slice(1))) found.push(pid); } }
  if (!found.length) return;
  const all = processes(), lost = new Set(all.filter(q => found.includes(q.pid) && q.parent === 1 && Date.parse(q.since) >= +new Date(since) - 2000).map(q => q.pid));
  for (const pid of lost) for (const q of all) if (q.parent === pid) lost.add(q.pid);   // a Set also visits what is added on the way
  lost.forEach(end1);
}
function shell(line: string, o: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; show?: boolean; until?: () => boolean; follow?: boolean }): Promise<Ran> {
  if (!signals) { signals = true; for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, () => { groups.forEach(killGroup); followers.forEach(f => f.end()); process.exit(130); }); }
  return new Promise(resolve => {
    const t0 = Date.now();
    const c = spawn('sh', ['-c', LIFELINE + line], { cwd: o.cwd, env: o.env, detached: true, stdio: ['ignore', o.show ? 'inherit' : 'pipe', o.show ? 'inherit' : 'pipe', 'pipe'] });
    if (c.pid) groups.add(c.pid);
    const all = o.follow && c.pid ? follow(c.pid) : null, looks = all && setInterval(all.look, 500);
    if (all) followers.add(all);
    const kill = () => { all?.look(); if (c.pid) killGroup(c.pid); all?.end(); };
    let out = '', stdout = '', timedOut = false, over = false, code: number | null = null, late: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => { timedOut = true; kill(); }, o.timeoutMs);
    const watch = o.until && setInterval(() => { if (o.until!()) { timedOut = true; kill(); } }, 250);
    const finish = () => {
      if (over) return;
      over = true; clearTimeout(timer); clearTimeout(late); clearInterval(watch); if (looks) clearInterval(looks); if (all) followers.delete(all);
      for (const x of c.stdio) x?.destroy();
      if (c.pid) groups.delete(c.pid);
      resolve({ code: timedOut ? null : code, ms: Date.now() - t0, timedOut, out, stdout });
    };
    c.stdout?.setEncoding('utf8').on('data', (x: string) => { out = (out + x).slice(-KEEP); stdout = (stdout + x).slice(-KEEP); });
    c.stderr?.setEncoding('utf8').on('data', (x: string) => { out = (out + x).slice(-KEEP); });
    c.stdio[3]?.on('error', () => { /* the command ended first */ });
    c.on('error', e => { out += e.message; finish(); });
    c.on('exit', x => { code = x; kill(); late = setTimeout(finish, 2000); });   // a process that left the group may still hold the pipe
    c.on('close', finish);
  });
}
const KEEP = 4_000_000;   // characters of output
const tail = (s: string, n = 15) => s.trim().split('\n').slice(-n).join('\n');

// A lane is the environment one command runs in: a slot number for ports, a name for databases, its own temp and cache
// folders, and only the variables listed here or in the config. Every check, of the baseline and of each candidate, uses the
// first slot of the run, one after another, so all of them see the same conditions; agents use the ones after it. No slot
// is 0: for a numbered resource, such as a Redis database, 0 is the one everybody uses.
const SHELL_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TZ'];
interface Lane { who: string; key: string; slot: number; cwd: string; tmp: string; env: NodeJS.ProcessEnv }
const fill = (s: Settings, l: { key: string; slot: number }, text: string) => text.split('{lane}').join(l.key).split('{slot}').join(String(l.slot)).replace(/\{port(?:\+(\d))?\}/g, (_, n) => String(s.port_base + l.slot * 10 + Number(n ?? 0)));
// The temp folder of an agent has a name that is known before, so that the fence of the others can close it.
const tmpOf = (r: Run, who: string) => join(realpathSync(tmpdir()), `botsman-${r.uid}-${who}`);
function openLane(r: Run, who: string, nth: number, cwd: string, cache?: string, known = false): Lane {
  const s = r.settings, slot = s.slot_base + 1 + nth;
  const key = `${r.task}_${r.run}_${who}`.toLowerCase().replace(/[^a-z0-9]+/g, '_') + '_' + s.tag;   // another checkout may run the same task
  let tmp = tmpOf(r, who);
  if (known) { removeAll(tmp); mkdirSync(tmp, { mode: 0o700 }); } else tmp = mkdtempSync(join(tmpdir(), 'botsman-'));
  const env: NodeJS.ProcessEnv = {};
  for (const k of [...SHELL_ENV, ...s.pass_env]) if (process.env[k] !== undefined) env[k] = process.env[k];
  env.TMPDIR = join(tmp, 't'); env.XDG_CACHE_HOME = cache ?? join(tmp, 'c');
  mkdirSync(env.TMPDIR); mkdirSync(env.XDG_CACHE_HOME, { recursive: true });
  for (const [k, v] of [...Object.entries(s.env), ...s.resources.flatMap(x => Object.entries(x.env ?? {}))]) env[k] = fill(s, { key, slot }, v);
  Object.assign(env, { BOTSMAN_REGATTA: `${r.task}/${r.run}`, BOTSMAN_LANE: key, BOTSMAN_SLOT: String(slot), BOTSMAN_PORT: fill(s, { key, slot }, '{port}') });
  return { who, key, slot, cwd, tmp, env };
}
const closeLane = (l: Lane) => removeAll(l.tmp);
// Also a folder that somebody made read-only. A leftover is worth a line and not a run.
function removeAll(dir: string) {
  const go = () => rmSync(dir, { recursive: true, force: true });
  try { go(); } catch {
    const open = (d: string) => { try { if (lstatSync(d).isDirectory()) { chmodSync(d, 0o700); for (const n of readdirSync(d)) open(join(d, n)); } } catch { /* what stays is named below */ } };
    open(dir);
    try { go(); } catch (e: any) { console.log(`⚠ ${dir} could not be removed (${e.code}). Delete it yourself`); }
  }
}
const answers = (host: string, port: number) => new Promise<boolean>(ok => { const c = connect({ host, port }); const end = (v: boolean) => { c.destroy(); ok(v); }; c.setTimeout(500, () => end(false)); c.on('connect', () => end(true)); c.on('error', () => end(false)); });
async function freePorts(r: Run, l: Lane) {
  const texts = [...Object.values(r.settings.env), ...r.settings.resources.flatMap(x => Object.values(x.env ?? {}))].join(' ');
  for (const p of new Set([...texts.matchAll(/\{port(?:\+\d)?\}/g)].map(m => Number(fill(r.settings, l, m[0]))))) {
    if (await answers('127.0.0.1', p) || await answers('::1', p)) throw new Stop(`port ${p} is in use, so the checks would talk to something else. Stop what listens there, or change config regatta.port_base for the next run`);
  }
}
async function raise(r: Run, l: Lane) {
  await freePorts(r, l);
  // "down" first: a run that was cut off may have left the resource behind, and "up" has to start from nothing.
  for (const x of [...r.settings.resources].reverse()) if (x.down) await shell(fill(r.settings, l, x.down), { cwd: l.cwd, env: l.env, timeoutMs: r.settings.check_timeout_s * 1000 });
  for (const x of r.settings.resources) if (x.up) {
    const ran = await shell(fill(r.settings, l, x.up), { cwd: l.cwd, env: l.env, timeoutMs: r.settings.check_timeout_s * 1000 });
    if (ran.code !== 0) throw new Stop(`resource "${x.name}" could not be prepared for ${l.key}, so nothing was decided about any candidate:\n${redact(r, tail(ran.out))}`);
  }
}
async function lower(r: Run, l: Lane) {
  for (const x of [...r.settings.resources].reverse()) if (x.down && !notOurs(r, l.who, x)) {
    const ran = await shell(fill(r.settings, l, x.down), { cwd: existsSync(l.cwd) ? l.cwd : ROOT, env: l.env, timeoutMs: r.settings.check_timeout_s * 1000 });
    if (ran.code !== 0) console.log(`⚠ resource "${x.name}" was not removed for ${l.key}: ${redact(r, tail(ran.out, 2))}`);
  }
}
// Values of variables passed in from the person's shell never reach a log or the manifest. The longest first: one may
// contain another.
function redact(r: Run, text: string): string {
  const known = [...r.settings.pass_env, ...Object.values(CFG.regatta.programs).flatMap(x => x?.pass_env ?? [])].map(k => [k, process.env[k] ?? '']).filter(([, v]) => v.length >= 4).sort((a, b) => b[1].length - a[1].length);
  for (const [k, v] of known) text = text.split(v).join(`[${k}]`);
  return text;
}

// ----- worktrees -----

// Git keeps a new worktree locked until its files are written. When it was killed before that, one --force is refused,
// hence two. The second call is for a folder that is already gone. Never "git worktree prune": it forgets every worktree of
// the repository whose folder is away at that moment, also those of other work on a disk that is not connected.
const forgetTree = (dir: string) => { if (!existsSync(dir)) gitTry(['worktree', 'remove', '--force', '--force', dir]); };
function dropTree(dir: string) {
  gitTry(['worktree', 'remove', '--force', '--force', dir]);
  rmSync(dir, { recursive: true, force: true });
  forgetTree(dir);
}
function addTree(dir: string, a: string[]) {
  if (existsSync(dir)) return;
  dropTree(dir);   // what git still knows about it
  mkdirSync(dirname(dir), { recursive: true });
  gitDo(['worktree', 'add', '-q', ...a]);
}
// Git was stopped while it made this worktree, or it is none.
function halfMade(dir: string): boolean {
  const own = gitTry(['rev-parse', '--absolute-git-dir'], dir);
  return !own.ok || existsSync(join(own.out.trim(), 'locked'));
}
// Only for the script's own copies (check-*, adopt): they hold nothing that is not a commit somewhere else.
function dropCopy(r: Run, name: string) {
  if (!/^(check-(base|c\d+)|adopt)$/.test(name)) throw new Stop(`refusing to remove ${rel(treeOf(r, name))}`);
  rmSync(markOf(r, name), { force: true });
  dropTree(treeOf(r, name));
}
async function setUp(r: Run, l: Lane) {
  if (!r.settings.setup) return;
  const ran = await shell(r.settings.setup, { cwd: l.cwd, env: l.env, timeoutMs: r.settings.check_timeout_s * 1000 });
  if (ran.code !== 0) throw new Stop(`setup (config regatta.setup) ${ran.timedOut ? 'ran out of time' : 'failed'} in ${rel(l.cwd)}:\n${redact(r, tail(ran.out))}`);
}

// ----- the checks of one commit, in a clean copy of it -----

async function freshCopy(r: Run, who: string, sha: string) {
  const name = `check-${who}`, dir = treeOf(r, name);
  dropCopy(r, name);
  addTree(dir, ['--detach', dir, sha]);
  const l = openLane(r, 'check', 0, homeOf(r, name));
  try { await setUp(r, l); } finally { closeLane(l); }
  put(markOf(r, name), sha);
}
// The resources of the checks exist only inside this. The manifest says so first: if the script is killed, the next command
// removes them.
async function withResources<T>(r: Run, who: string, work: (l: Lane) => Promise<T>): Promise<T> {
  reserve(r, 'check');
  const l = openLane(r, 'check', 0, homeOf(r, `check-${who}`));
  try {
    r.raised = true; saveRun(r);
    await raise(r, l);
    return await work(l);
  } finally { await lower(r, l); closeLane(l); r.raised = false; saveRun(r); }
}

const allFiles = (dir: string) => (existsSync(dir) ? (readdirSync(dir, { recursive: true, withFileTypes: true }).filter(x => x.isFile() && x.name !== '.DS_Store').map(x => relative(dir, join(x.parentPath, x.name)).split(sep).join('/')).sort()) : []);
// The first link on the way to a file in a copy. Behind it lies something that is not the copy.
function linkOn(at: string, f: string): string | null {
  const parts = f.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/')).find(x => lstatSync(join(at, x), { throwIfNoEntry: false })?.isSymbolicLink()) ?? null;
}
// Lays the hidden files over a copy. What stands in their way goes: it is only a copy. Answers with a link that is in the way.
function layHidden(r: Run, at: string): string {
  const from = join(runDir(r), 'hidden'), files = allFiles(from);
  for (const f of files) { const x = linkOn(at, f); if (x) return x; }
  for (const f of files) {
    for (let x = posix.dirname(f); x !== '.'; x = posix.dirname(x)) if (lstatSync(join(at, x), { throwIfNoEntry: false })?.isDirectory() === false) rmSync(join(at, x));
    mkdirSync(dirname(join(at, f)), { recursive: true }); rmSync(join(at, f), { recursive: true, force: true }); cpSync(join(from, f), join(at, f));
  }
  return '';
}
async function checkCommit(r: Run, who: string, sha: string): Promise<{ results: Result[]; output: Map<string, string> }> {
  const results: Result[] = [], output = new Map<string, string>();
  await freshCopy(r, who, sha);   // the setup comes first, because "up" may need what it installs
  const dir = treeOf(r, `check-${who}`), at = homeOf(r, `check-${who}`);
  await withResources(r, who, async l => {
    let shut = '';
    for (const [i, c] of r.checks.entries()) {
      const log = join(runDir(r), 'logs', `${who}-${String(i + 1).padStart(2, '0')}-${c.name.replace(/[^\w.-]+/g, '_')}.log`);
      if (c.kind === 'hidden' && r.checks[i - 1]?.kind !== 'hidden') shut = layHidden(r, l.cwd);
      if (c.kind === 'hidden' && shut) {
        if (who === 'base') throw new Stop(`${shut} is a link, so the hidden files would land outside the copy. Give them a path without links`);
        put(log, `$ ${c.run}\nnot run: ${shut} is a link in this candidate, and the files of the hidden checks would land behind it\n`);
        output.set(c.name, ''); results.push({ name: c.name, acs: c.acs, pass: false, code: null, timed_out: false, ms: 0, log: rel(log) });
        continue;
      }
      const go = () => shell(c.run, { cwd: l.cwd, env: l.env, timeoutMs: r.settings.check_timeout_s * 1000 });
      const ran = await go(), its = redact(r, ran.stdout), today = join(runDir(r), 'compare', `${c.name}.txt`);
      let more = '', differs: number | undefined;
      if (c.kind === 'compare' && ran.code === 0) {
        if (who === 'base') {
          if (ran.stdout.length >= KEEP) throw new Stop(`Compare ${c.name} prints ${KEEP / 1e6} million characters or more, and that much is not compared. Let it print less: fewer inputs, or a checksum for each part`);
          put(today, its);
          await lower(r, l); await raise(r, l);   // what the first run wrote is not there for the second, as for every candidate
          if (redact(r, (await go()).stdout) !== its) throw new Stop(`Compare ${c.name} prints something else when it runs again on the same code, so a difference would say nothing. Leave out what changes by itself, such as times and random numbers, and let it start from the same data each time: something may be left from the first run`);
        } else {
          const mine = join(runDir(r), 'compare', `${c.name}-${who}.txt`);
          put(mine, its);
          const same = its === readFileSync(today, 'utf8'), diff = same ? '' : gitTry(['diff', '--no-index', '--text', '--no-color', '--no-ext-diff', '-U0', today, mine]).out;
          const parts = diff.slice(Math.max(0, diff.indexOf('\n@@') + 1)).split(/^@@.*\n?/m).slice(1).map(x => x.trimEnd().split('\n'));
          differs = same ? 0 : Math.max(1, parts.map(x => Math.max(...['-', '+'].map(k => x.filter(y => y.startsWith(k)).length))).reduce((x, y) => x + y, 0));
          more = `\n--- against today's code: ${differs ? `${differs} line(s) differ` : 'the same'}\n${parts.map(x => x.join('\n')).join('\n') || (same ? '' : `git shows no difference. Compare ${rel(today)} and ${rel(mine)}`)}\n`;
        }
      }
      const text = redact(r, ran.out);
      put(log, `$ ${c.run}\n${text}\n${ran.timedOut ? `stopped after ${r.settings.check_timeout_s} s` : `exit ${ran.code}`}\n${more}`);
      output.set(c.name, text);
      results.push({ name: c.name, ...(differs === undefined ? {} : { differs }), acs: c.acs, pass: ran.code === 0, code: ran.code, timed_out: ran.timedOut, ms: ran.ms, log: rel(log) });
    }
  });
  // The copy of a candidate that passes stays for the evaluator: as its commit is, without the hidden files.
  const hidden = r.checks.some(c => c.kind === 'hidden') ? allFiles(join(runDir(r), 'hidden')) : [];
  if (hidden.length) {
    for (const f of hidden) if (!linkOn(at, f)) rmSync(join(at, f), { recursive: true, force: true });
    gitDo(['reset', '-q', '--hard'], dir);
    for (const d of new Set(hidden.map(f => posix.dirname(f)))) if (d !== '.' && !linkOn(at, d)) gitTry(['clean', '-fdq', '--', d], at);
  }
  return { results, output };
}

// ----- start -----

const planFileOf = (t: Task) => rel(planPath(t)).split(sep).join('/');

const newCand = (id: string, slot: number, branch: string, focus: string | null, crew?: Crew): Cand => ({ id, slot, branch, focus, status: 'pending', attempts: 0, turn: 0, started_at: null, deadline: null, commit: null, settled_at: null, model: null, usage: null, reasons: [], notes: [], files: [], rulings: [], late: 0, raised: false, checks: null, samples: null, agent: crew ? agentText(crew) : null, trouble: '', judged: {}, findings: [], summary: '' });
function settingsOf(t: Task, run: string, parallel: number, timeout_s: number, guarded: string[]): Settings {
  const R = CFG.regatta, texts = (env: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(env ?? {}).map(([k, v]) => [k, String(v)])), rs = R.resources ?? [];
  return { parallel: rs.some(x => x.exclusive) ? 1 : parallel, timeout_s, setup: R.setup, check_timeout_s: R.check_timeout_s, samples: R.samples, protected: guarded, resources: rs.map(x => ({ ...x, env: texts(x.env) })), env: texts(R.env), pass_env: R.pass_env, port_base: R.port_base, slot_base: -1, tag: digest(`${ROOT} ${t.id} ${run}`).slice(0, 4) };
}
// Entries of the ledger about earlier runs would tell an agent what others tried.
const quiet = (text: string) => text.split('\n').filter(l => !/^- \d{4}-\d\d-\d\d \d\d:\d\d · regatta r\d+/.test(l)).join('\n');

async function regattaStart(ctx: Ctx, t: Task): Promise<number> {
  const R = CFG.regatta, no: string[] = [], notes: string[] = [];
  if (!R.enabled) throw new Stop('regatta is off in .botsman/config.json (regatta.enabled)');
  // Agents the script starts itself, one candidate each. Without --with, the session that called this starts them.
  const wanted = args.includes('--with') ? (optVal('--with') === 'last' ? mine().last.join(',') : optVal('--with') ?? '') : null;
  let crew: Crew[] = [];
  if (wanted !== null) try { crew = await lineup(wanted); } catch (e) { if (!(e instanceof Stop)) throw e; no.push(...e.message.split('\n')); }
  const n = crew.length || Number(optVal('--candidates') ?? R.candidates);
  if (crew.length && optVal('--candidates') && Number(optVal('--candidates')) !== n) no.push(`--with names ${n} agents and --candidates says ${optVal('--candidates')}: leave --candidates out`);
  if (n > MOST) no.push(`at most ${MOST} candidates fit in one run`);
  if (!Number.isInteger(n) || n < 2 || n > R.max_candidates) no.push(`${crew.length ? '--with must name' : '--candidates must be a number'} from 2 to ${R.max_candidates}${crew.length ? ' agents' : ''} (config regatta.max_candidates)`);
  for (const [k, v] of Object.entries({ parallel: R.parallel, timeout_s: R.timeout_s, ideas_timeout_s: R.ideas_timeout_s, check_timeout_s: R.check_timeout_s, samples: R.samples, port_base: R.port_base })) if (!Number.isInteger(v) || v < 1 || v > 2e6) no.push(`config regatta.${k} must be a whole number from 1 to 2000000`);   // a longer time does not fit a timer
  const focus = args.flatMap((a, i) => (a === '--focus' ? [args[i + 1] ?? ''] : []));
  if (focus.length > n) no.push(`${focus.length} --focus for ${n} candidates`);
  const old = lastRun(t.id);
  // A run that never got to a candidate (the setup failed, a port was taken) has nothing to keep: a new one replaces it.
  if (old && isOpen(old) && old.status !== 'pending') no.push(`${old.run} of ${t.id} is still open (${old.status}): resume it, adopt a candidate or cancel it first`);
  const branch = currentBranch();
  if (taskOfBranch(branch) !== t.id) no.push(`this checkout is on ${branch}: switch to the ${BRANCH}${t.id}-… branch, the one branch of the task`);
  else for (const stage of ['take', 'plan']) for (const l of gate(ctx, stage, t.id)) (l.level === 'fail' ? no : l.level === 'warn' ? notes : []).push(l.msg);
  if (BRANCH_RE.test(`regatta/${t.id}/r1/c01`)) no.push(`git.branch_prefix "${BRANCH}" would read the candidates' branches (regatta/…) as claims`);
  for (const b of ['regatta', `regatta/${t.id}`]) if (gitTry(['show-ref', '--verify', '--quiet', `refs/heads/${b}`]).ok) no.push(`there is a branch called "${b}", and git cannot have ${b}/… next to it. Rename it first: git branch -m ${b} NEW-NAME`);
  if (!planOf(t).exists) no.push(`${t.id} has no plan: a Regatta always needs one, whatever its size`);
  else {
    const ap = approvalOf(t);
    if (!ap.last) no.push(`nobody approved this plan yet. A committed plan is not an approved one: show it, and record the person's yes with "${RUN} approve ${t.id} --by … --words …"`);
    else if (!ap.current) no.push(approvalGone(t));
  }
  const spec = regattaSpec(t);
  no.push(...spec.errors, ...resourceProblems(R.resources));
  const guarded = R.protected.map(tidyPath);
  for (const c of spec.checks) if (c.path && !has('HEAD', c.path)) no.push(`${c.path} is not in the last commit. The shared tests are written and committed before the run starts`);
  for (const [f, where] of [...spec.protect.map(x => [x, 'plan, Protect']), ...guarded.map(x => [x, 'config regatta.protected'])]) if (!has('HEAD', f)) no.push(`${f} (${where}) is not in the last commit, so it would protect nothing. Write the exact path of a file or a folder: patterns such as * do not work`);
  const secret = join(WORK_DIR, t.id, 'hidden'), hides = spec.checks.some(c => c.kind === 'hidden'), laid = hides ? allFiles(secret) : [];
  if (hides && !laid.length) no.push(`the plan has a Hidden line, and ${rel(secret)}/ is empty. Put the files of the hidden checks there, with the paths they have in the project`);
  for (const f of laid) if (has('HEAD', f)) no.push(`the hidden file ${f} is also in the project: give it another name`);
  // The scripts behind a comparison or a measurement decide, so a candidate must not change them.
  const files = planOf(t).files, theirs = [...spec.checks.filter(c => c.kind === 'compare').map(c => c.run), spec.metric?.run ?? ''].flatMap(x => x.split(/[\s'"]+/)).filter(x => /^[\w.@][\w./@-]*$/.test(x)).map(tidyPath);
  for (const f of new Set(theirs)) if (gitTry(['cat-file', '-t', `HEAD:./${f}`]).out.trim() === 'blob' && ![...spec.protect, ...guarded].some(p => under(f, p))) {
    if (files.some(p => under(f, p))) notes.push(`a Compare or Metric line runs ${f}, and the plan lets the candidates change it. Name it in a Protect line, unless it is what they build`); else spec.protect.push(f);
  }
  const busy = unfinishedGit();
  if (busy) no.push(`${busy} is not finished in this checkout`);
  const d = dirty();
  if (d.tracked.length) no.push(`changes that are not committed: ${d.tracked.join(', ')}. The candidates start from a commit and would not see them`);
  if (d.untracked.length) notes.push(`files git does not know, which the candidates will not see: ${d.untracked.join(', ')}`);
  if (!R.protected.length) notes.push('config regatta.protected is empty: a candidate that loosens a lint, type or test setting is only pointed out to the evaluator, not refused');
  for (const m of new Set(notes)) if (!no.includes(m)) console.log(`⚠ ${m}`);
  if (no.length) { for (const m of new Set(no)) console.log(`✖ ${m}`); console.log(`\nregatta ${t.id}: not started`); return 1; }
  await mustFitIn(crew.map(x => x.agent));
  if (old) {
    if (old.status === 'pending') { old.status = 'cancelled'; for (const c of old.candidates) c.status = 'cancelled'; saveRun(old); console.log(`${old.run} never got to a candidate: it is cancelled, and this run replaces it`); }
    await settle(t, old);
  }

  // A number that was never used: not here, not on a branch, and not in the ledger, which may come from another clone.
  const taken = [...runNames(t.id), ...gitDo(['for-each-ref', '--format=%(refname)', `refs/heads/regatta/${t.id}/`]).split('\n').map(x => x.split('/')[4] ?? ''), ...planOf(t).ledger.map(l => l.match(/ · regatta (r\d+)\b/)?.[1] ?? '')].map(x => Number(x.match(/^r(\d+)$/)?.[1] ?? 0));
  const name = `r${Math.max(0, ...taken) + 1}`;
  const r: Run = {
    schema: FORMAT, task: t.id, run: name, uid: digest(`${ROOT} ${t.id} ${name} ${Date.now()} ${process.pid}`).slice(0, 6), status: 'pending', outcome: null, recommended: null, tied: [], why: '',
    created_at: new Date().toISOString(), updated_at: '', branch: branch!, baseline: headOf(), versions: { plan: planVersion(t), task: taskVersion(t) }, approval: approvalOf(t).last!, host: `${process.platform} ${process.arch}, node ${process.version}`,
    settings: settingsOf(t, name, R.parallel, R.timeout_s, guarded),
    checks: spec.checks, acs: t.ac.filter(a => !a.struck).map(a => ({ n: a.n, text: a.text.replace(/\n/g, ' / '), verify: a.verify })), judge: spec.judge, metric: spec.metric, open: spec.open, fixed: spec.fixed, protect: spec.protect, plan_files: planOf(t).files, untracked: d.untracked,
    baseline_checks: null, baseline_samples: null, adoption: null, alerts: [], started: false, raised: false, logged: [],
    candidates: Array.from({ length: n }, (_, i) => {
      const id = `c${String(i + 1).padStart(2, '0')}`;
      return newCand(id, i + 1, `regatta/${t.id}/${name}/${id}`, focus[i]?.trim() || null, crew[i]);
    }),
  };
  // The same brief and plan for everyone, frozen now.
  put(join(runDir(r), 'brief.md'), quiet(briefTask(ctx, t)));
  put(join(runDir(r), 'plan.md'), quiet(readFileSync(planPath(t), 'utf8')));
  for (const f of laid) { mkdirSync(dirname(join(runDir(r), 'hidden', f)), { recursive: true }); cpSync(join(secret, f), join(runDir(r), 'hidden', f)); }   // frozen like the plan
  saveRun(r);
  if (crew.length) remember(m => { m.last = crew.map(agentText); });
  return continueStart(t, r);
}

// From "pending" to "running". Each step is skipped when it is already done, so `resume` can call it again.
async function continueStart(t: Task, r: Run): Promise<number> {
  lease(r);
  if (!r.baseline_checks) {
    console.log(`${r.run}: checking the baseline ${short(r.baseline)}`);
    let done: Awaited<ReturnType<typeof checkCommit>>;
    try { done = await checkCommit(r, 'base', r.baseline); } catch (e) {
      if (e instanceof Stop) e.message += `\n\nNo candidate has started, and ${r.run} can go on. If the cause is outside the project, fix it and run ${RUN} regatta resume ${t.id}. If the config, the plan or a file has to change, commit that and start again: ${RUN} regatta ${t.id}`;
      throw e;
    }
    const { results, output } = done;
    const wrong: string[] = [];
    for (const c of r.checks) {
      const got = results.find(x => x.name === c.name)!;
      console.log(`  ${c.name}: ${got.pass ? 'passes' : got.timed_out ? 'runs out of time' : 'fails'} on the baseline (the plan says it ${c.baseline})`);
      if (c.kind === 'compare' && !got.pass) wrong.push(`Compare ${c.name} has to run on today's code, and ${got.timed_out ? 'runs out of time' : 'fails'}: fix the command (${got.log})`);
      else if (c.baseline === 'passes' && !got.pass) wrong.push(`${c.name} should pass on the baseline and ${got.timed_out ? 'runs out of time' : 'fails'}: either the branch is broken, or the plan should say "baseline fails" and why (${got.log})`);
      if (c.baseline === 'fails' && got.pass) wrong.push(`${c.name} should fail on the baseline and passes: it does not prove what the task adds`);
      if (c.baseline === 'fails' && got.timed_out) wrong.push(`${c.name} ran out of time on the baseline (${r.settings.check_timeout_s} s, config regatta.check_timeout_s), so nobody knows whether it fails for the expected reason (${got.log})`);
      if (c.baseline === 'fails' && !got.pass && !got.timed_out && !output.get(c.name)!.toLowerCase().includes(c.reason.toLowerCase())) wrong.push(`${c.name} fails on the baseline for another reason: "${c.reason}" is not in its output (${got.log})`);
    }
    r.baseline_checks = results;
    if (wrong.length) {
      r.status = 'failed'; r.alerts.push(...wrong); saveRun(r);
      for (const m of wrong) console.log(`✖ ${m}`);
      console.log(`\n${r.run}: stopped before any candidate. Fix the tests or the plan (a changed plan needs a new yes), then start again.`);
      return 1;
    }
    saveRun(r);
  }
  for (const c of r.candidates) await placeCandidate(t, r, c);
  r.status = 'running'; r.started = true;
  saveRun(r);
  await settle(t, r);
  console.log(`\n${r.run} of ${t.id}: ${r.candidates.length} candidates from ${short(r.baseline)}, at most ${r.settings.parallel} at once, ${r.settings.timeout_s} s each.`);
  printNext(r);
  return 0;
}

// The worktree, the branch and the card of one candidate. What is already there stays as it is.
async function placeCandidate(t: Task, r: Run, c: Cand) {
  const dir = treeOf(r, c.id), ready = markOf(r, c.id);
  // Without its mark a worktree was never handed to an agent, so one that git did not finish holds no work.
  if (existsSync(dir) && !existsSync(ready) && halfMade(dir)) dropTree(dir);
  if (!existsSync(dir)) {
    rmSync(ready, { force: true });
    addTree(dir, shaOf(`refs/heads/${c.branch}`) ? [dir, c.branch] : ['-b', c.branch, dir, c.commit ?? r.baseline]);
  }
  if (c.agent && !(existsSync(copyOf(r, c)) && existsSync(ready))) { rmSync(ready, { force: true }); makeCopy(r, c); }
  if (!existsSync(ready)) {
    const l = laneOf(r, c);
    try { await setUp(r, l); } finally { closeLane(l); }
    put(ready, '');
  }
  put(join(runDir(r), 'candidates', `${c.id}.md`), c.agent ? workOrder(t, r, c) : candidateCard(t, r, c));
}

const sayTo = (r: Run, c: Cand) => join(runDir(r), 'candidates', `${c.id}.report.json`);
function candidateCard(t: Task, r: Run, c: Cand): string {
  const dir = treeOf(r, c.id), home = homeOf(r, c.id);
  const o = [`# Candidate ${label(c)} · ${t.id} · ${t.title}`, ''];
  o.push(`- Your worktree: \`${dir}\`. Read and change files only there.${home === dir ? '' : ` The project is in \`${home}\`; paths here and in the plan start from it.`} Start every shell command with \`cd ${shq(home)}\`.`);
  o.push(`- Your branch: \`${c.branch}\`, from the baseline \`${r.baseline}\``);
  o.push(`- Brief: \`${join(runDir(r), 'brief.md')}\``);
  o.push(`- Plan: \`${join(runDir(r), 'plan.md')}\``);
  o.push(`- Time: ${r.settings.timeout_s} s from the moment you are started. Only what is committed by then counts.`, `- Your report: write it to \`${sayTo(r, c)}\``);
  o.push(`- Run tests, builds and servers like this, never directly. It gives you your own database, port, cache and temp folder:`, '', '  ```bash', `  node ${shq(SCRIPT)} regatta exec ${t.id} ${ref(r, c)} -- <command>`, '  ```', '');
  return [...o, ...terms(r, c)].join('\n');
}
const hiddenAcs = (r: Run) => { const n = [...new Set(r.checks.filter(x => x.kind === 'hidden').flatMap(x => x.acs))]; return n.length ? ` (${n.map(x => 'AC' + x).join(', ')})` : ''; };
// The same terms for every candidate, whoever starts it.
function terms(r: Run, c: Cand): string[] {
  const o: string[] = [];
  o.push('## Direction', '', c.focus ?? 'None given. Choose the approach you think is best within what is open.', '');
  o.push('## Open: yours to decide', '', ...r.open.map(x => `- ${x}`), '');
  if (r.fixed.length) o.push('## Fixed: not yours to change', '', ...r.fixed.map(x => `- ${x}`), '');
  o.push('## You are checked by', '', ...r.checks.filter(x => x.kind !== 'hidden').map(x => `- \`${x.run}\`${x.acs.length ? ` (${x.acs.map(n => 'AC' + n).join(', ')})` : ''}${x.kind === 'compare' ? ': its answers are compared with those of today\'s code, and a person looks at every difference' : ''}`), ...(r.checks.some(x => x.kind === 'hidden') ? [`- hidden checks${hiddenAcs(r)}: the plan has their line, and you do not get their files. They use other data than the open ones and other kinds of trouble, so build for the requirement and not for the tests`] : []), ...r.judge.map(j => `- the evaluator: ${j.acs.map(n => 'AC' + n).join(', ')} · ${j.what}`));
  if (r.metric) o.push(`- measured: ${r.metric.name} (${r.metric.unit}, ${r.metric.better} is better), \`${r.metric.run}\``);
  o.push('', '## Files you must not change', '', 'Changing one of these ends your candidate, whatever the reason.', '', ...protectedPaths(r).map(x => `- \`${x}\``), `- a test or a test helper that exists already${namedTests(r).length ? `, except ${namedTests(r).map(x => `\`${x}\``).join(', ')}, which the plan names` : ''}. New ones are fine`, '- an existing entry of `scripts` in a `package.json`, or a new one that runs before, after or at install (`pre…`, `post…`, `prepare`), also in a package you add', '');
  return o;
}

// What decides the comparison, and what belongs to the task as a whole. A path that ends in "/" is a folder.
function protectedPaths(r: Run): string[] {
  const tools = SELF === SCRIPT ? [] : [dirname(SELF).split(sep).join('/') + '/'];
  return [...new Set(['.botsman/', `${DELIVERY_REL}/`, `${DECISIONS_REL}/`, ...tools, ...Object.values(AGENTS).flatMap(a => [`${a.skill}/`, `${a.roles}/`, a.hooks, a.rules]), ...new Set(['.github/workflows/', `${here('.github/workflows')}/`]),
    ...r.checks.flatMap(c => (c.path ? [c.path] : [])), ...r.protect, ...r.settings.protected])];
}
// Tests that exist already, and what they load, decide with the shared ones. A plan that wants one changed names that very
// file in "files"; a folder there is not enough.
const TEST_FILE = /(^|\/)(tests?|__tests__|specs?|__mocks__|fixtures|__fixtures__|testdata|e2e)\/|(^|\/)([^/]*[._-])?(test|spec)s?([._-][^/]*)?$|(^|\/)conftest\.py$|[a-z0-9]Tests?\.[a-z]+$/;
const namedTests = (r: Run) => r.plan_files.map(tidyPath).filter(f => TEST_FILE.test(f) && gitTry(['cat-file', '-t', `${r.baseline}:./${f}`]).out.trim() === 'blob');

// ----- candidates at work -----

function candOf(r: Run, id: string | undefined): Cand {
  const n = Number(id?.match(/^c?0*(\d+)$/i)?.[1] ?? NaN);
  const c = r.candidates.find(x => Number(x.id.slice(1)) === n);
  if (!c) throw new Stop(`name a candidate of ${r.run}: ${r.candidates.map(label).join(', ')}`);
  return c;
}
// "C01" is enough while the task has one run here. With more, the run has to be named: an agent, or a session, of an earlier
// run would otherwise work on the candidate of the same name in the new one.
function pick(task: string, last: Run, who: string | undefined): Cand {
  const m = who?.match(/^(r\d+)\/(.+)$/i), run = m?.[1].toLowerCase(), names = runNames(task);
  if (!run && names.length > 1) { const c = candOf(last, who); throw new Stop(`${task} has more than one run here, so name the run too: ${ref(last, c)}`); }
  if (run && !names.includes(run)) throw new Stop(`${task} has no ${run} on this machine: ${names.join(', ')}`);
  if (run && run !== last.run) throw new Stop(`${run} is over (${readRun(task, run).status}), and nothing more can be done with its candidates. The last run is ${last.run}`);
  return candOf(last, m ? m[2] : who);
}
const MAX_ATTEMPTS = 2;   // a candidate whose agent was lost may be started once more, on the same worktree
const overdue = (c: Cand) => c.status === 'running' && !!c.deadline && Date.now() > +new Date(c.deadline);
const laneOf = (r: Run, c: Cand, known = false) => openLane(r, c.id, c.slot, c.agent ? resolve(copyOf(r, c), projectPrefix() || '.') : homeOf(r, c.id), join(runDir(r), 'cache', c.id), known);

// The task's own checkout while candidates work: only the ledger of the plan may change there.
function strayChanges(t: Task, r: Run): string[] {
  const d = dirty(), plan = planFileOf(t), out: string[] = [];
  const files = [...d.tracked.filter(f => f !== plan), ...d.untracked.filter(f => !r.untracked.includes(f))];
  if (files.length) out.push(`the task's own checkout has changes that were not there at the start: ${files.join(', ')}. A candidate may have worked in the wrong folder`);
  out.push(...changedSince(t, r));
  const pushed = gitDo(['for-each-ref', '--format=%(refname:short)', 'refs/remotes']).split('\n').filter(x => x.includes(`/regatta/${r.task}/${r.run}/`));
  if (pushed.length) out.push(`candidates' branches were published: ${pushed.join(', ')}`);
  return out;
}

// The gates of the start hold as long as the run is open: a decision, a dependency or the task itself may change meanwhile.
const closedGates = (ctx: Ctx, t: Task) => {
  const no = new Set(['take', 'plan'].flatMap(stage => gate(ctx, stage, t.id)).filter(l => l.level === 'fail').map(l => l.msg));
  return no.size ? [`${t.id} can no longer be worked on: ${[...no].join('; ')}`] : [];
};
function changedSince(t: Task, r: Run): string[] {
  return [...(planVersion(t) !== r.versions.plan ? [`the plan changed after ${r.run} started`] : []), ...(taskVersion(t) !== r.versions.task ? [`the task changed after ${r.run} started`] : [])];
}
// The versions are the ones of the start, and the yes to them was taken back or lost.
const yesGone = (t: Task, r: Run) => (!changedSince(t, r).length && !approvalOf(t).current ? ['the yes to this plan is no longer in the ledger'] : []);
// Why no candidate of this run may start now.
function offCourse(ctx: Ctx, t: Task, r: Run): string[] {
  const at = currentBranch();
  return at !== r.branch ? [`this checkout is on ${at}, and ${r.run} belongs to ${r.branch}`] : [...changedSince(t, r), ...yesGone(t, r), ...closedGates(ctx, t)];
}
function mustGoOn(ctx: Ctx, t: Task, r: Run) {
  const no = offCourse(ctx, t, r);
  if (no.length) throw new Stop(`no candidate of ${r.run} can start:\n${no.map(x => `  ${x}`).join('\n')}\nThe person said yes to what was there at the start. Undo the change, or cancel this run (${RUN} regatta cancel ${t.id}) and start a new one.`);
}

async function regattaBegin(ctx: Ctx, t: Task, r: Run, c: Cand): Promise<number> {
  if (r.status !== 'running') throw new Stop(`${r.run} is ${r.status}, so no candidate can start`);
  const again = args.includes('--again');
  if (c.status === 'running' && !again) throw new Stop(`${label(c)} is already running since ${c.started_at}. If its agent is gone, start it once more with --again`);
  if (c.status !== 'pending' && c.status !== 'running') throw new Stop(`${label(c)} is ${c.status}: a settled candidate is not started again`);
  if (c.attempts >= MAX_ATTEMPTS) throw new Stop(`${label(c)} was already started ${c.attempts} times. Settle it: submit ${label(c)} --commit SHA, --timed-out or --failed "why"`);
  const others = r.candidates.filter(x => x.status === 'running' && x !== c);
  if (others.length >= r.settings.parallel) throw new Stop(`${others.map(label).join(', ')} still running, and at most ${r.settings.parallel} may run at once${r.settings.resources.some(x => x.exclusive) ? ' (a resource is exclusive)' : ''}`);
  mustGoOn(ctx, t, r);
  if (again) {   // the commands of the lost agent end first: they use the same worktree and resources
    c.turn++; saveRun(r);
    const left = stillAtWork(r, c);
    if (left.length) throw new Stop(`a command of ${label(c)} is still running (process ${left.join(', ')}). Stop it, then begin again`);
  }
  await placeCandidate(t, r, c);
  reserve(r, c.id);
  const l = laneOf(r, c);
  c.raised = true; saveRun(r);   // before "up": if this is killed, the next command removes what it left
  try { await raise(r, l); } catch (e) {
    if (c.status === 'pending') { await lower(r, l); c.raised = false; saveRun(r); giveBack(r, c.id); }   // nobody is at work, so nothing is kept
    throw e;
  } finally { closeLane(l); }
  c.status = 'running'; c.attempts++; c.model = optVal('--model') ?? c.model;
  c.started_at = new Date().toISOString(); c.deadline = new Date(Date.now() + r.settings.timeout_s * 1000).toISOString();
  saveRun(r);
  console.log(`${label(c)} started (attempt ${c.attempts} of ${MAX_ATTEMPTS}), until ${c.deadline}\nrole:     botsman-candidate\ncard:     ${join(runDir(r), 'candidates', `${c.id}.md`)}\nworktree: ${treeOf(r, c.id)}`);
  return 0;
}

// For an agent at work it takes no lock: candidates call it side by side, and it changes nothing in the run. For a
// candidate that passed it runs in the clean copy, with the resources of the checks, one command at a time: that is how the
// evaluator, or the person, tries something without touching a database of their own.
async function regattaExec(t: Task, r: Run, c: Cand): Promise<number> {
  if (!PASSTHROUGH.length) throw new Stop('usage: regatta exec <TASK> <C> -- <command>');
  const line = PASSTHROUGH.length === 1 ? PASSTHROUGH[0] : PASSTHROUGH.map(shq).join(' ');
  const closed = () => { if (!isOpen(r)) throw new Stop(`${r.run} is over (${r.status}), and nothing runs in it any more: ${label(c)} is ${c.status}`); };
  closed();
  if (c.status === 'passed' && existsSync(markOf(r, `check-${c.id}`))) {
    lockRuns(r.task);
    c = candOf(r = readRun(r.task, r.run), c.id);
    closed();   // it may have been cancelled while this waited
    await settle(t, r);
    return withResources(r, c.id, async l => {
      const ran = await shell(line, { cwd: l.cwd, env: l.env, timeoutMs: r.settings.check_timeout_s * 1000, show: true });
      if (ran.timedOut) console.error(`stopped after ${r.settings.check_timeout_s} s`);
      return ran.code ?? 124;
    });
  }
  const { ran, stopped } = await whileAtWork(r, c, (l, limit) => shell(line, { cwd: l.cwd, env: l.env, show: true, ...limit }));
  if (stopped) console.error(stopped);
  return ran.code ?? 124;
}
// Something of a candidate that ends with its time, or when it is settled, cancelled or started anew.
async function whileAtWork(r: Run, c: Cand, work: (l: Lane, limit: { timeoutMs: number; until: () => boolean }) => Promise<Ran>, agent = false): Promise<{ ran: Ran; stopped: string }> {
  // The note comes before the look at the manifest. Whoever settles this candidate writes the manifest first and then waits
  // for the notes, so a command either sees that it is too late or is waited for.
  const note = join(atWork(r, c), String(process.pid));
  put(note, '');
  try {
    c = candOf(r = readRun(r.task, r.run), c.id);
    if (c.status !== 'running') throw new Stop(`${label(c)} is ${c.status}, not running`);
    const left = +new Date(c.deadline!) - Date.now(), turn = c.turn;
    if (left <= 0) throw new Stop(`the time of ${label(c)} ended at ${c.deadline}. Stop and report what is committed`);
    const now = () => { try { return candOf(readRun(r.task, r.run), c.id); } catch { return null; } };
    const over = () => { try { utimesSync(note, new Date(), new Date()); } catch { /* the run was removed */ } const x = now(); return x?.status !== 'running' || x.turn !== turn; };
    const l = laneOf(r, c, agent);
    try {
      const ran = await work(l, { timeoutMs: left, until: over });
      return { ran, stopped: !ran.timedOut ? '' : over() ? `stopped: ${ref(r, c)} is ${now()?.turn === turn ? now()!.status : 'started anew'}` : `stopped: the time of ${label(c)} is over` };
    } finally { closeLane(l); }
  } finally { rmSync(note, { force: true }); }
}
// Commands of a candidate that are still running, after giving them the time to see that they have to stop. Each touches its
// note four times a second. An old note is one of a command that was killed, and its process number may be somebody else's now.
const atWork = (r: Run, c: Cand) => join(runDir(r), 'at-work', c.id);
function stillAtWork(r: Run, c: Cand): number[] {
  const dir = atWork(r, c);
  for (let i = 0; ; i++) {
    const left = (existsSync(dir) ? readdirSync(dir) : []).map(Number).filter(pid => { try { return alive(pid) && Date.now() - statSync(join(dir, String(pid))).mtimeMs < 5000; } catch { return false; } });
    if (!left.length || i >= 50) { if (!left.length) rmSync(dir, { recursive: true, force: true }); return left; }
    sleep(100);
  }
}

async function regattaSubmit(t: Task, r: Run, c: Cand): Promise<number> {
  const failed = optVal('--failed'), late = args.includes('--timed-out');
  // Some hosts say what an agent used only after everything else.
  if (settled(c) && c.status !== 'cancelled' && failed === undefined && !late && !optVal('--commit') && !optVal('--report') && (optVal('--usage') || optVal('--model'))) {
    c.usage = optVal('--usage') ?? c.usage; c.model = optVal('--model') ?? c.model; saveRun(r);
    if (existsSync(reportFile(r))) writeReport(t, r);
    console.log(`${label(c)}: ${[c.model, c.usage].filter(Boolean).join(', ')}`);
    return 0;
  }
  if (r.status !== 'running' && r.status !== 'evaluating') throw new Stop(`${r.run} is ${r.status}`);
  // A candidate whose own change breaks the setup is settled by hand, after its submission.
  if (c.status !== 'running' && !(failed && (c.status === 'pending' || (c.status === 'evaluating' && !c.checks)))) throw new Stop(`${label(c)} is ${c.status}, not running`);
  const report = optVal('--report') ?? (failed === undefined && !late && existsSync(sayTo(r, c)) ? sayTo(r, c) : undefined);
  let said: any = null;
  if (report) {
    try { said = JSON.parse(readFileSync(report, 'utf8')); } catch (e: any) { throw new Stop(`--report ${report}: ${e.message}`); }
    if (typeof said !== 'object' || !said || Array.isArray(said)) throw new Stop(`--report ${report}: it must be a JSON object`);
    if (!Array.isArray(said.rulings ?? []) || (said.rulings ?? []).some((x: any) => typeof x?.text !== 'string' || !x.text.trim() || typeof x.architectural !== 'boolean')) throw new Stop(`--report ${report}: each of "rulings" must be { "text": "…", "architectural": true or false }`);
    // An arrow at the end of a ruling means "became this decision". Only a person's decision can say that.
    if (!Array.isArray(said.concerns ?? []) || (said.concerns ?? []).some((x: any) => typeof x !== 'string')) throw new Stop(`--report ${report}: "concerns" must be a list of texts`);
    c.concerns = (said.concerns ?? []).map((x: string) => oneLine(redact(r, x))).filter(Boolean);
    c.rulings = (said.rulings ?? []).map((x: any) => ({ text: oneLine(x.text).replace(/→/g, '->'), architectural: x.architectural }));
  }
  if (failed !== undefined || late) {
    c.status = late ? 'timed_out' : 'failed';
    c.reasons.push(late ? `no result within ${r.settings.timeout_s} s` : oneLine(failed || 'no reason given'));
  } else {
    const tip = shaOf(`refs/heads/${c.branch}`), sha = shaOf(optVal('--commit') ?? said?.commit ?? tip ?? ''), dir = treeOf(r, c.id), end = +new Date(c.deadline!), over = Date.now() > end;
    if (!sha) throw new Stop('name the commit: --commit SHA (or --failed "why", or --timed-out)');
    if (sha !== tip && !(over && tip && isAncestor(sha, tip))) throw new Stop(`${short(sha)} is not the tip of ${c.branch} (${short(tip)})`);
    const its = typeof said?.commit === 'string' ? shaOf(said.commit.trim()) : null;
    if (typeof said?.commit === 'string' && (!its || !isAncestor(its, tip!) || isAncestor(its, r.baseline))) throw new Stop(`--report ${report}: it is about commit ${short(said.commit.trim())}, which is not on ${c.branch}. Is it the report of another candidate or run?`);
    if (sha === r.baseline || !isAncestor(r.baseline, sha)) throw new Stop(`${short(sha)} does not build on the baseline ${short(r.baseline)}`);
    if (gitDo(['rev-list', '--merges', `${r.baseline}..${sha}`]).trim()) throw new Stop(`${c.branch} has a merge commit: a candidate is a straight line of commits from the baseline`);
    const d = dirty(dir);
    if (!over && d.tracked.length + d.untracked.length) throw new Stop(`${label(c)} has work that is not committed: ${[...d.tracked, ...d.untracked].join(', ')}. The checks see commits only`);
    // Only what was committed in time counts. Later commits stay on the branch and are not looked at.
    const line = gitDo(['log', '--format=%H %cI', `${r.baseline}..${sha}`]).trim().split('\n').map(x => x.split(' '));
    const at = line.findIndex(([, when]) => +new Date(when) <= end);
    if (at < 0) { c.commit = sha; c.status = 'timed_out'; c.reasons.push(`its first commit came after its time was over (${c.deadline})`); }
    else { c.commit = line[at][0]; c.late = at; c.status = 'evaluating'; }
  }
  c.settled_at = new Date().toISOString(); c.usage = optVal('--usage') ?? c.usage; c.model = optVal('--model') ?? c.model; c.trouble = optVal('--trouble') ?? '';
  if (said) put(join(runDir(r), 'candidates', `${c.id}.json`), JSON.stringify(said, null, 2) + '\n');
  if (r.candidates.every(settled)) r.status = 'evaluating';
  for (const a of strayChanges(t, r)) if (!r.alerts.includes(a)) { r.alerts.push(a); console.log(`⚠ ${a}`); }
  saveRun(r);
  await settle(t, r);
  console.log(`${label(c)}: ${c.status}${c.commit ? ` ${short(c.commit)}` : ''}${c.reasons.length ? ` (${c.reasons.at(-1)})` : ''}${c.late ? ` (${c.late} later commit(s) came after its time and do not count)` : ''}`);
  printNext(r);
  return 0;
}

// ----- verify: the script checks each commit itself -----

const SETTINGS_FILE = /(^|\/)(package\.json|Makefile|pyproject\.toml|setup\.cfg|tox\.ini|tsconfig[^/]*\.json|\.[^/]*rc(\.[a-z]+)?|[^/]+\.config\.[a-z]+|binding\.gyp|\.pnpmfile\.cjs|pnpm-workspace\.yaml|package\.(ya?ml|json5))$/;
const under = (f: string, p: string) => f === p || f.startsWith(p.endsWith('/') ? p : p + '/');
function integrity(r: Run, c: Cand): string[] {
  const broken: string[] = [];
  c.files = changedFiles(r.baseline, c.commit!);
  const guard = protectedPaths(r);
  const hit = c.files.filter(f => guard.some(g => under(f, g)));
  if (hit.length) broken.push(`changed files that decide the comparison or belong to the whole task: ${hit.join(', ')}`);
  const tests = c.files.filter(f => TEST_FILE.test(f) && !hit.includes(f) && has(r.baseline, f)), named = namedTests(r);
  const others = tests.filter(f => !named.includes(f));
  if (others.length) broken.push(`changed tests or test helpers that were there before: ${others.join(', ')}. A candidate may add new ones, and change only those the plan names in "files"`);
  for (const f of c.files.filter(x => basename(x).toLowerCase() === 'package.json')) {
    // Like npm, which skips a byte order mark. Not there: no scripts, so in a new package every install script is a new one.
    // Not readable here, or a link to another file: null.
    const at = (sha: string): Record<string, unknown> | null => {
      const mode = gitDo(['ls-tree', sha, '--', f]).slice(0, 6);
      if (!mode) return {};
      try { const x = JSON.parse(gitDo(['show', `${sha}:./${f}`]).replace(/^\uFEFF/, '')); return mode !== '120000' && typeof x === 'object' && x ? x.scripts ?? {} : null; } catch { return null; }
    };
    const was = at(r.baseline) ?? {}, is = at(c.commit!);
    if (!is) { broken.push(`${f} cannot be read, so nobody can tell which scripts npm would run`); continue; }
    // npm runs pre… and post… scripts by themselves, so a new one changes what an old command does.
    const byItself = (k: string) => /^((pre|post)?(install|prepare|dependencies)|prepublish|pnpm:devPreinstall)$/.test(k) || (/^(pre|post)/.test(k) && k.replace(/^(pre|post)/, '') in was);
    const moved = [...Object.keys(was).filter(k => is[k] !== was[k]), ...Object.keys(is).filter(k => !(k in was) && byItself(k))];
    if (moved.length) broken.push(`changed scripts the checks may run: ${f} ${moved.join(', ')}`);
  }
  c.notes = c.late ? [`${c.late} later commit(s) came after its time and are not part of this`] : [];
  const allowed = tests.filter(f => named.includes(f));
  if (allowed.length) c.notes.push(`changed existing tests, which the plan allows: ${allowed.join(', ')}`);
  const settings = c.files.filter(f => SETTINGS_FILE.test(f) && !hit.includes(f));
  if (settings.length) c.notes.push(`changed settings that can change what a check means: ${settings.join(', ')}`);
  return broken;
}

// Not a fault: sometimes the better way lies outside. The person should see it.
const beyond = (r: Run, c: Cand): string[] => { const f = c.notes.some(x => x.startsWith('files outside the plan')) ? [] : c.files.filter(x => !r.plan_files.some(p => under(x, p))); return [...(f.length ? [`files the plan does not name: ${f.join(', ')}`] : []), ...(c.beyond ?? [])]; };
async function regattaVerify(t: Task, r: Run): Promise<number> {
  const waiting = r.candidates.filter(c => !settled(c));
  if (r.status !== 'evaluating') throw new Stop(waiting.length && r.status === 'running' ? `${waiting.map(label).join(', ')} not settled yet. The checks run alone, so that nobody shares a machine, a port or a database with them` : `${r.run} is ${r.status}`);
  for (const a of strayChanges(t, r)) if (!r.alerts.includes(a)) { r.alerts.push(a); console.log(`⚠ ${a}`); }
  for (const c of r.candidates.filter(x => x.status === 'evaluating' && !x.checks)) {
    const broken = integrity(r, c);
    if (broken.length) { c.status = 'failed'; c.reasons.push(...broken); c.checks = []; saveRun(r); console.log(`${label(c)}: FAIL, ${broken.join('; ')}`); continue; }
    console.log(`${label(c)}: checking ${short(c.commit)}`);
    const { results } = await checkCommit(r, c.id, c.commit!);
    c.checks = results;
    c.notes.push(...results.filter(x => x.differs).map(x => `${x.name}: ${x.differs} line(s) differ from what today's code answers (${x.log}). Say of each whether it is meant`));
    const bad = results.filter(x => !x.pass);
    c.status = bad.length ? 'failed' : 'passed';
    c.reasons.push(...bad.map(x => `${x.name} ${x.timed_out ? 'ran out of time' : 'fails'} (${x.log})`));
    saveRun(r);
    for (const x of results) console.log(`  ${x.pass ? '✓' : '✖'} ${x.name}  ${(x.ms / 1000).toFixed(1)} s${x.differs === undefined ? '' : x.differs ? `, ${x.differs} line(s) differ from today's code` : ', the same as today'}`);
  }
  if (r.metric && !measured(r) && eligible(r).length) await measure(r);
  if (!eligible(r).length) {
    r.outcome = 'NO_WINNER'; r.status = 'failed'; r.why = 'No candidate passed the required checks.';
    saveRun(r); await settle(t, r);
    console.log(`\n${r.run}: NO_WINNER. ${r.why} ${rel(join(runDir(r), 'report.md'))}`);
    printNext(r);
    return 0;
  }
  saveRun(r); await settle(t, r);
  console.log(`\nPassed the checks: ${eligible(r).map(label).join(', ')}. The evaluator reads ${rel(join(runDir(r), 'evaluation-pack.md'))}`);
  printNext(r);
  return 0;
}

// After three rounds more of them often change nothing: ranges that meet will go on meeting, and a wide gap stays one. Only a
// narrow gap can be chance, and needs the rest of the rounds.
function clear(m: RMetric, xs: Stat[]): boolean {
  return xs.every((a, i) => xs.slice(i + 1).every(b => { const gap = Math.max(b.min - a.max, a.min - b.max); return gap <= 0 || gap > 2 * (a.max - a.min + b.max - b.min); }));
}
// The metric, for the baseline and every candidate that passed: one warm-up round that does not count, then rounds in
// turn, each in another order, so a slow minute of the machine hits all of them.
async function measure(r: Run) {
  const m = r.metric!;
  const rows = [{ who: 'base', sha: r.baseline, c: null as Cand | null }, ...eligible(r).map(c => ({ who: c.id, sha: c.commit!, c: c as Cand | null }))].map(x => ({ ...x, samples: [] as number[], broken: '' }));
  console.log(`measuring ${m.name}: at most ${r.settings.samples} rounds after a warm-up`);
  for (const x of rows) {
    const dir = treeOf(r, `check-${x.who}`), mark = markOf(r, `check-${x.who}`);
    const whole = existsSync(mark) && readFileSync(mark, 'utf8') === x.sha && existsSync(dir) && gitTry(['rev-parse', 'HEAD'], dir).out.trim() === x.sha;
    if (whole) gitDo(['reset', '-q', '--hard'], dir); else await freshCopy(r, x.who, x.sha);
  }
  for (let i = 0; i <= r.settings.samples && !(i > 3 && clear(m, rows.filter(x => !x.broken).map(x => stat(x.samples)!))); i++) for (let k = 0; k < rows.length; k++) {
    const x = rows[(i + k) % rows.length];
    if (x.broken) continue;
    await withResources(r, x.who, async l => {
      const ran = await shell(m.run, { cwd: l.cwd, env: l.env, timeoutMs: r.settings.check_timeout_s * 1000 });
      const last = ran.stdout.trim().split('\n').at(-1)?.trim() ?? '';
      put(join(runDir(r), 'logs', `${x.who}-metric-${i}.log`), redact(r, `$ ${m.run}\n${ran.out}\nexit ${ran.code}\n`));
      const plain = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(last);
      if (ran.code !== 0 || !plain || !Number.isFinite(Number(last))) x.broken = ran.code === 0 ? `its last line is "${redact(r, last).slice(0, 60)}", not a ${plain ? 'finite ' : ''}number` : ran.timedOut ? 'it ran out of time' : `it exits ${ran.code}`;
      else if (i > 0) x.samples.push(Number(last));
    });
  }
  for (const x of rows) {
    if (!x.c) { if (x.broken) r.alerts.push(`${m.name} could not be measured on the baseline: ${x.broken}`); else r.baseline_samples = x.samples; continue; }
    if (x.broken) { x.c.status = 'failed'; x.c.samples = []; x.c.reasons.push(`${m.name} could not be measured: ${x.broken}`); } else x.c.samples = x.samples;
  }
}
const rounds = (r: Run) => Math.max(0, ...[r.baseline_samples, ...r.candidates.map(c => c.samples)].map(x => x?.length ?? 0));
const measured = (r: Run) => eligible(r).every(c => c.samples);
interface Stat { median: number; min: number; max: number }
function stat(xs: number[] | null): Stat | null {
  if (!xs?.length) return null;
  const s = [...xs].sort((a, b) => a - b), h = s.length >> 1;
  return { median: s.length % 2 ? s[h] : s[h - 1] / 2 + s[h] / 2, min: s[0], max: s.at(-1)! };
}
// Two results differ only when their ranges do not meet: a gap inside the spread of the runs is not a difference. How much
// matters is a share of today's value, also between two candidates.
function versus(m: RMetric, a: Stat, b: Stat, today: Stat | null): 'better' | 'worse' | 'same' | 'small' {
  const whole = Math.abs(today?.median ?? 0) || Math.min(Math.abs(a.median), Math.abs(b.median));
  if ((a.max < b.min || a.min > b.max) && Math.abs(a.median - b.median) * 100 < (m.matters ?? 0) * whole) return 'small';
  if (a.max < b.min) return m.better === 'lower' ? 'better' : 'worse';
  if (a.min > b.max) return m.better === 'higher' ? 'better' : 'worse';
  return 'same';
}
const num = (n: number) => String(Math.abs(n) >= 1000 ? Math.round(n) : Number(n.toPrecision(4)));
const statText = (m: RMetric, s: Stat | null) => (s ? `${num(s.median)} ${m.unit} (${num(s.min)}–${num(s.max)})` : '—');
function metricLines(r: Run): string[] {
  const m = r.metric;
  if (!m) return [];
  const base = stat(r.baseline_samples), rows = eligible(r).map(c => ({ c, s: stat(c.samples)! })).filter(x => x.s);
  const say = { better: 'measurably better', worse: 'measurably worse', same: 'no measurable difference', small: `a difference, but less than the ${m.matters}% of today's value that count` };
  const out = rows.flatMap(x => (base ? [`${label(x.c)} against the baseline: ${say[versus(m, x.s, base, base)]}`] : []));
  for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) out.push(`${label(rows[i].c)} against ${label(rows[j].c)}: ${say[versus(m, rows[i].s, rows[j].s, base)]}`);
  return out;
}

// ----- the evaluator -----

function evaluationPack(t: Task, r: Run): string {
  const o = [`# Evaluation pack · ${t.id} · ${t.title} · ${r.run}`, '', `Baseline \`${r.baseline}\`. The candidates below passed every required check, run by the script on the exact commit. Who or what wrote them, and with which direction, is left out on purpose.`, ''];
  o.push(`- Brief: \`${join(runDir(r), 'brief.md')}\``, `- Plan: \`${join(runDir(r), 'plan.md')}\``, `- To try something in a candidate's copy, run it like this, never directly. It gives you an empty database, a port and a temp folder of your own: \`cd ${shq(ROOT)} && node ${shq(SCRIPT)} regatta exec ${t.id} ${ref(r, eligible(r)[0])} -- <command>\``, '');
  o.push('## Acceptance criteria', '', ...r.acs.map(a => `- **AC${a.n}** · ${a.verify.join(', ')} — ${a.text}`), '');
  const secret = r.checks.filter(c => c.kind === 'hidden').map(c => c.name);
  if (secret.length) o.push(`Hidden from the candidates: ${secret.join(', ')}. Everyone below passed ${secret.length > 1 ? 'them' : 'it'}. The files are in \`${join(runDir(r), 'hidden')}\`, and were taken out of the copies again on purpose.`, '');
  if (r.judge.length) o.push('## Yours to judge', '', 'No command proves these. Give each candidate a verdict with the reason.', '', ...r.judge.map(j => `- ${j.acs.map(n => 'AC' + n).join(', ')} · ${j.what}`), '');
  if (r.fixed.length) o.push('## Fixed: a candidate that changes one of these has a blocking finding', '', ...r.fixed.map(x => `- ${x}`), '');
  if (r.fixed.some(x => /held by .*the evaluator/.test(x))) o.push('Where one is held by "the evaluator", that is you: say in the summary of each candidate whether it holds.', '');
  for (const c of eligible(r)) {
    o.push(`## ${label(c)}`, '', `- Commit \`${c.commit}\`, checked out in \`${homeOf(r, `check-${c.id}`)}\``, `- Diff: \`git diff ${r.baseline} ${c.commit}\``, `- Checks: ${c.checks!.map(x => `${x.name} ${x.pass ? 'pass' : 'fail'}`).join(', ')}`);
    if (r.metric) o.push(`- ${r.metric.name}: ${statText(r.metric, stat(c.samples))}`);
    o.push(...c.rulings.map(x => `- Its own call (${x.architectural ? 'architectural' : 'local'}): ${x.text}`), ...(c.concerns ?? []).map(x => `- Its own doubt: ${x}`), ...c.notes.map(n => `- Look at: ${n}`), ...beyond(r, c).map(x => `- Beyond the task: ${x}`), '', '```', gitDo(['diff', '--stat', r.baseline, c.commit!]).trimEnd(), '```', '');
  }
  const m = metricLines(r);
  if (m.length) o.push(`## ${r.metric!.name}`, '', `Median (lowest–highest) of ${rounds(r)} runs, ${r.metric!.better} is better. When the ranges meet, the difference is not measurable${r.metric!.matters ? `, and one below ${r.metric!.matters}% of the baseline does not count: neither may decide` : ' and must not decide'}.`, '', `- Baseline: ${statText(r.metric!, stat(r.baseline_samples))}`, ...m.map(x => `- ${x}`), '');
  o.push('## Your answer', '', `Each entry of "candidates" names the commit it is about, exactly like this.${r.judge.length ? '' : ' No criterion is left for you alone, so "ac" stays empty.'}`, '', '```json', '{', '  "candidates": {', eligible(r).map(c => `    "${label(c)}": { "commit": "${c.commit}", "summary": "…", "ac": {}, "findings": [], "beyond": [] }`).join(',\n'), '  }', '}', '```', '');
  o.push(...languageRules());
  return o.join('\n');
}

async function regattaEvaluate(t: Task, r: Run): Promise<number> {
  if (r.status !== 'evaluating' || !verified(r)) throw new Stop(r.status === 'evaluating' ? `the checks have not run for every candidate: ${RUN} regatta verify ${t.id}` : `${r.run} is ${r.status}`);
  const file = optVal('--file');
  if (!file) throw new Stop('usage: regatta evaluate <TASK> --file evaluation.json');
  let e: any;
  try { e = JSON.parse(readFileSync(file, 'utf8')); } catch (x: any) { throw new Stop(`${file}: ${x.message}`); }
  const obj = (x: any) => typeof x === 'object' && x !== null && !Array.isArray(x);
  if (!obj(e) || !obj(e.candidates ?? {})) throw new Stop(`${file}: it must be a JSON object with "candidates", "outcome" and "why"`);
  const no: string[] = [], judged = r.judge.flatMap(j => j.acs).map(n => `AC${n}`), passed = eligible(r);
  const by = new Map<string, any>(Object.entries(e.candidates ?? {}).map(([k, v]) => [k.toUpperCase(), v]));
  for (const k of by.keys()) if (!passed.some(c => label(c) === k)) no.push(`${k} did not pass the checks (or does not exist), so it is not evaluated`);
  const out = new Set<Cand>();
  for (const c of passed) {
    const v = by.get(label(c));
    if (!obj(v)) { no.push(`${label(c)} is missing`); continue; }
    if (typeof v.commit !== 'string' || !v.commit.trim()) no.push(`${label(c)}: "commit" is missing. Copy it from the evaluation pack: it shows which code the verdict is about`);
    else if (v.commit.trim().toLowerCase() !== c.commit) no.push(`${label(c)}: the verdict is for commit ${short(v.commit.trim())}, and ${label(c)} of ${r.run} is ${short(c.commit)}`);
    if (typeof v.summary !== 'string' || !v.summary.trim()) no.push(`${label(c)}: no summary`);
    for (const ac of judged) { const x = v.ac?.[ac]; if (typeof x?.pass !== 'boolean' || typeof x.why !== 'string' || !x.why.trim()) no.push(`${label(c)}: ${ac} needs { "pass": true or false, "why": "…" }`); else if (!x.pass) out.add(c); }
    if (!Array.isArray(v.findings ?? [])) { no.push(`${label(c)}: "findings" must be a list`); continue; }
    if (!Array.isArray(v.beyond ?? []) || (v.beyond ?? []).some((x: any) => typeof x !== 'string' || !x.trim())) no.push(`${label(c)}: "beyond" must be a list of texts`);
    for (const f of v.findings ?? []) { if (!['blocking', 'minor'].includes(f?.severity) || typeof f.where !== 'string' || typeof f.what !== 'string' || !f.where || !f.what) no.push(`${label(c)}: a finding needs severity (blocking or minor), where and what`); else if (f.severity === 'blocking') out.add(c); }
  }
  const left = passed.filter(c => !out.has(c)).map(label);
  const rec = e.recommended ? String(e.recommended).toUpperCase() : null, tied = [...new Set(list(e.tied).map(x => x.toUpperCase()))];
  if (typeof e.why !== 'string' || !e.why.trim()) no.push('no "why": say what decided it');
  if (!['WINNER', 'TIE', 'NO_WINNER'].includes(e.outcome)) no.push('outcome must be WINNER, TIE or NO_WINNER');
  if (e.outcome === 'WINNER' && (!rec || !left.includes(rec))) no.push(`WINNER needs "recommended", one of the candidates without a blocking finding or a failed AC: ${left.join(', ') || 'there is none'}`);
  if (e.outcome === 'TIE' && (tied.length < 2 || tied.some(x => !left.includes(x)))) no.push(`TIE needs "tied", two or more of ${left.join(', ') || 'nobody'}`);
  if (e.outcome === 'NO_WINNER' && left.length) no.push(`NO_WINNER means nobody met the requirements, and ${left.join(', ')} did. If they are equally good, that is a TIE`);
  if (no.length) { for (const m of no) console.log(`✖ ${m}`); console.log('\nevaluation not recorded'); return 1; }
  for (const c of passed) {
    const v = by.get(label(c));
    c.summary = oneLine(v.summary); c.beyond = (v.beyond ?? []).map((x: string) => oneLine(x)); c.findings = (v.findings ?? []).map((f: any) => ({ severity: f.severity, where: oneLine(f.where), what: oneLine(f.what) }));
    c.judged = Object.fromEntries(judged.map(ac => [ac, { pass: v.ac[ac].pass, why: oneLine(v.ac[ac].why) }]));
    if (out.has(c)) { c.status = 'failed'; c.reasons.push(...Object.entries(c.judged).filter(([, x]) => !x.pass).map(([ac, x]) => `${ac}: ${x.why}`), ...c.findings.filter(f => f.severity === 'blocking').map(f => `${f.where}: ${f.what}`)); }
  }
  r.outcome = e.outcome; r.recommended = e.outcome === 'WINNER' ? rec : null; r.tied = e.outcome === 'TIE' ? tied : []; r.why = oneLine(e.why);
  r.status = e.outcome === 'NO_WINNER' ? 'failed' : 'passed';
  put(join(runDir(r), 'evaluation.json'), JSON.stringify(e, null, 2) + '\n');
  saveRun(r); await settle(t, r);
  console.log(`${r.run}: ${outcomeText(r)}\n${r.why}\nReport: ${rel(join(runDir(r), 'report.md'))}`);
  printNext(r);
  return 0;
}
const outcomeText = (r: Run) => (r.outcome === 'WINNER' ? `WINNER, ${r.recommended} is recommended` : r.outcome === 'TIE' ? `TIE between ${r.tied.join(' and ')}` : r.outcome ?? 'no result yet');

// ----- what follows from the manifest -----
// The manifest is written first and is the truth. The report, the pack of the evaluator, the ledger entries and the removal
// of resources follow from it. When a command was cut off in between, this names what is missing, and the next command
// does it.

// Every candidate is checked and measured, and at least one is left to compare.
const verified = (r: Run) => r.status === 'evaluating' && r.candidates.every(c => c.status !== 'evaluating') && eligible(r).length > 0 && (!r.metric || measured(r));
const packFile = (r: Run) => join(runDir(r), 'evaluation-pack.md');
const reportFile = (r: Run) => join(runDir(r), 'report.md');
const stamp = (r: Run) => `<!-- ${[r.run, r.status, r.outcome ?? 'open', r.adoption?.phase === 'recorded' ? 'adopted' : 'not adopted'].join(', ')} -->`;
function owed(t: Task, r: Run): { what: string; pay: () => void | Promise<void> }[] {
  const out: ReturnType<typeof owed> = [];
  const down = (what: string, l: () => Lane, done: () => void) => out.push({ what, pay: async () => { const x = l(); try { await lower(r, x); } finally { closeLane(x); } done(); saveRun(r); giveBack(r, x.who); } });
  if (r.raised) down('the resources of the checks', () => openLane(r, 'check', 0, ROOT), () => { r.raised = false; });
  for (const c of r.candidates) if (c.raised && c.status !== 'running') down(`the resources of ${label(c)}`, () => {
    const left = stillAtWork(r, c);
    if (left.length) console.log(`⚠ a command of ${label(c)} is still running (process ${left.join(', ')}), and its resources are removed now`);
    return laneOf(r, c);
  }, () => { c.raised = false; });
  // The ledger belongs to the task branch.
  const plan = currentBranch() === r.branch && existsSync(planPath(t)) ? readFileSync(planPath(t), 'utf8') : null;
  // Written once: a line somebody took out later stays out.
  const log = (due: boolean, entry: string, rest = '') => {
    if (!due || plan === null || r.logged.includes(entry) || inLedger(r, plan, entry)) return;
    out.push({ what: `the ledger entry "${entry}"`, pay: () => { addToLedger(planPath(t), `- ${nowStamp()} · regatta ${r.run} · ${entry}${rest}${signed(r)}`); r.logged.push(entry); saveRun(r); } });
  };
  log(r.started, 'started', ` · baseline ${r.baseline} · plan ${r.versions.plan} · ${r.candidates.length} candidates${r.candidates.some(c => c.agent) ? `: ${r.candidates.map(c => c.agent).join(', ')}` : ''}`);
  log(!!r.outcome, 'result', ` · ${outcomeText(r)} · ${r.candidates.map(c => `${label(c)} ${c.status}${c.commit ? ' ' + short(c.commit) : ''}`).join(', ')}`);
  log(r.started && r.status === 'cancelled', 'cancelled');
  if (verified(r) && !existsSync(packFile(r))) out.push({ what: 'the evaluation pack', pay: () => put(packFile(r), evaluationPack(t, r)) });
  if ((verified(r) || r.outcome || (r.started && r.status === 'cancelled')) && !(existsSync(reportFile(r)) && readFileSync(reportFile(r), 'utf8').endsWith(stamp(r) + '\n'))) out.push({ what: 'the report', pay: () => writeReport(t, r) });
  return out;
}
async function settle(t: Task, r: Run) { for (const o of owed(t, r)) await o.pay(); }

// ----- the report -----

function acResult(r: Run, c: Cand, n: number): string {
  const j = c.judged[`AC${n}`];
  const by = c.checks?.filter(x => x.acs.includes(n)) ?? [];
  if (by.some(x => !x.pass) || j?.pass === false) return 'fail';
  if (!c.checks?.length) return 'not checked';
  if (r.judge.some(x => x.acs.includes(n)) && !j) return 'not judged';
  return by.length || j ? 'pass' : 'not checked';
}
function writeReport(t: Task, r: Run) {
  const o = [`# Regatta ${r.run} · ${t.id} · ${t.title}`, ''];
  o.push(`**${outcomeText(r)}.** ${r.why}`, '');
  o.push(`- Baseline: \`${r.baseline}\` on \`${r.branch}\``, `- Plan \`${r.versions.plan}\`, approved by ${r.approval.by} on ${r.approval.at}: "${r.approval.words}"`, `- Checks ran on ${r.host}, one commit at a time, each in a clean copy`, '');
  const cols = ['Candidate', 'Checks', ...(r.metric ? [`${r.metric.name}, median (range)`] : []), 'Change', 'Verdict'];
  o.push(`| ${cols.join(' | ')} |`, `|${cols.map(() => '---').join('|')}|`);
  for (const c of r.candidates) {
    const size = c.commit ? gitTry(['diff', '--shortstat', r.baseline, c.commit]).out.trim().replace(/ changed| insertions?| deletions?/g, '').replace(/, /g, ' ') : '—';
    const verdict = c.reasons.length ? c.reasons.join('; ') : [label(c) === r.recommended ? '**Recommended.**' : '', c.summary].filter(Boolean).join(' ');
    o.push(`| ${label(c)} | ${c.status === 'passed' || c.status === 'adopted' ? 'PASS' : c.status === 'failed' ? 'FAIL' : c.status} | ${r.metric ? statText(r.metric, stat(c.samples)) + ' | ' : ''}${esc(size)} | ${esc(verdict || '—')} |`);
  }
  if (r.metric) o.push('', `Baseline ${r.metric.name}: ${statText(r.metric, stat(r.baseline_samples))}. ${rounds(r)} runs each, ${r.metric.better} is better.`, '', ...metricLines(r).map(x => `- ${x}`));
  // The criteria the run started with. One that came or changed later was not what anybody built or checked.
  const acs = r.acs, now = t.ac.filter(a => !a.struck);
  const later = now.flatMap(a => { const was = acs.find(x => x.n === a.n); return !was ? [`AC${a.n} was added after the run started, so nobody checked it.`] : was.text !== a.text.replace(/\n/g, ' / ') ? [`AC${a.n} was changed after the run started: the results are for its old text.`] : []; });
  o.push('', '## Acceptance criteria', '', `| AC | ${r.candidates.map(label).join(' | ')} |`, `|---|${r.candidates.map(() => '---').join('|')}|`, ...acs.map(a => `| AC${a.n} | ${r.candidates.map(c => acResult(r, c, a.n)).join(' | ')} |`), ...(later.length ? ['', ...later.map(x => `- ${x}`)] : []));
  o.push('', '## Checks', '', `| Check | Baseline | ${r.candidates.map(label).join(' | ')} |`, `|---|---|${r.candidates.map(() => '---').join('|')}|`);
  const cell = (x: Result | undefined) => (x ? `[${x.differs !== undefined && x.pass ? (x.differs ? `${x.differs} differ` : 'same') : x.pass ? 'pass' : x.timed_out ? 'time out' : 'fail'}](logs/${basename(x.log)})` : '—');
  for (const k of r.checks) o.push(`| ${esc(k.name)}${k.kind === 'hidden' ? ' (hidden)' : ''} | ${cell(r.baseline_checks?.find(x => x.name === k.name))} | ${r.candidates.map(c => cell(c.checks?.find(x => x.name === k.name))).join(' | ')} |`);
  o.push('', '## Candidates', '');
  for (const c of r.candidates) {
    o.push(`### ${label(c)} · ${c.status}`, '');
    if (c.commit) o.push(`- Commit \`${c.commit}\`, diff: \`git diff ${r.baseline} ${c.commit}\``);
    o.push(`- Direction: ${c.focus ?? 'none given'}`, `- Model: ${c.model ?? 'not recorded'}. Time: ${c.started_at && c.settled_at ? `${Math.round((+new Date(c.settled_at) - +new Date(c.started_at)) / 1000)} s` : '—'}. Use: ${c.usage ?? 'not reported'}`);
    if (c.trouble) o.push(`- Its agent ended with an error: ${c.trouble}`);
    o.push(...c.reasons.map(x => `- Out: ${x}`), ...c.notes.map(x => `- Note: ${x}`), ...(c.concerns ?? []).map(x => `- Its own doubt: ${x}`), ...c.findings.map(f => `- [${f.severity}] ${f.where}: ${f.what}`), ...Object.entries(c.judged).map(([ac, x]) => `- ${ac} ${x.pass ? 'pass' : 'fail'}: ${x.why}`), '');
  }
  const more = r.candidates.filter(c => c.commit).flatMap(c => beyond(r, c).map(x => `- ${label(c)}: ${x}`));
  if (more.length) o.push('## Done beyond the task', '', ...more, '');
  if (r.alerts.length) o.push('## Worth knowing', '', ...r.alerts.map(a => `- ${a}`), '');
  if (r.adoption?.phase === 'recorded') o.push('## Adopted', '', `${r.adoption.candidate.toUpperCase()} as \`${r.adoption.result}\`, chosen by ${r.adoption.by} on ${r.adoption.at}: "${r.adoption.words}"`, '');
  put(reportFile(r), o.join('\n').trimEnd() + `\n\n${stamp(r)}\n`);
}

// ----- status and resume -----

function nextSteps(r: Run): string[] {
  const at = `${RUN} regatta`, id = r.task, out: string[] = [];
  if (r.adoption && r.adoption.phase !== 'recorded') return [`adopting ${r.adoption.candidate.toUpperCase()} is not finished (${r.adoption.phase}): ${at} adopt ${id} ${r.run}/${r.adoption.candidate.toUpperCase()} goes on from there`];
  if (r.status === 'pending') return [`the start was cut off: ${at} resume ${id}`];
  if (r.status === 'running') {
    const run = r.candidates.filter(c => c.status === 'running'), ours = r.candidates.filter(c => c.agent && !settled(c));
    if (ours.length) return [runner(r) ? `${RUN} regatta run ${id} is at work (process ${runner(r)}). It ends when every agent is done` : `let the agents work: ${at} run ${id}. It starts them, stops each at its time, takes the results and ends when all are done`];
    for (const c of run) out.push(overdue(c) ? `${label(c)} is over its time. Stop its agent if your host can. If it committed in time: ${at} submit ${id} ${ref(r, c)} --commit SHA. If not: --timed-out` : `${label(c)} runs until ${c.deadline}. Agent done: ${at} submit ${id} ${ref(r, c)} --commit SHA. Agent lost: ${c.attempts < MAX_ATTEMPTS ? `${at} begin ${id} ${ref(r, c)} --again` : '--failed "why"'}`);
    for (const c of r.candidates.filter(x => x.status === 'pending').slice(0, Math.max(0, r.settings.parallel - run.length))) out.push(`start ${label(c)}: ${at} begin ${id} ${ref(r, c)}, then its agent`);
  }
  if (r.status === 'evaluating') out.push(!verified(r) || !existsSync(packFile(r)) ? `run the checks: ${at} verify ${id}` : `give evaluation-pack.md to a botsman-evaluator, then: ${at} evaluate ${id} --file FILE`);
  if (r.status === 'passed') out.push(`show the report and ask which one to take, if any: ${at} adopt ${id} ${r.run}/${r.recommended ?? r.tied[0]} --by WHO --words TEXT, or ${at} cancel ${id}`);
  if (r.status === 'adopted' && r.checks.some(c => c.kind === 'hidden')) out.push(`the hidden checks have done their work: put the files of ${rel(join(runDir(r), 'hidden'))}/ into the project as ordinary tests`);
  if (r.status === 'adopted') out.push(`evidence under each AC, then ${RUN} review-pack ${id} and the full review rounds of a build, then the done gate`);
  if (r.status === 'failed') out.push('nothing to adopt. Another run, a changed plan or a normal build is the person\'s choice');
  return out;
}
function printNext(r: Run) { const n = nextSteps(r); if (n.length) console.log(['', 'Next:', ...n.map(x => `  ${x}`)].join('\n')); }

function regattaStatus(ctx: Ctx, t: Task, r: Run): number {
  const pid = lockHolder(taskLock(t.id)), busy = pid !== process.pid && !!pid && alive(pid);
  const missing = busy ? [] : owed(t, r).map(x => x.what);
  const off = isOpen(r) ? offCourse(ctx, t, r) : [];
  if (JSON_OUT) { emit('regatta', { ...r, next: nextSteps(r), missing, busy, blocked: off }); return 0; }
  console.log(`${r.run} of ${t.id} · ${t.title}: ${r.status}${r.outcome ? `, ${outcomeText(r)}` : ''}\nbaseline ${short(r.baseline)} on ${r.branch} · plan ${r.versions.plan}, approved by ${r.approval.by} on ${r.approval.at}`);
  for (const c of r.candidates) {
    const checks = c.checks?.length ? `checks ${c.checks.filter(x => x.pass).length}/${c.checks.length}` : '';
    console.log(`  ${label(c)}${c.agent ? ` ${c.agent}` : ''}  ${overdue(c) ? 'over its time' : c.status}${c.reasons.length ? ` (${c.reasons.join('; ')})` : ''}  ${[short(c.commit), checks, r.metric && c.samples?.length ? statText(r.metric, stat(c.samples)) : '', c.attempts > 1 ? `attempt ${c.attempts}` : '', c.settled_at ? `use: ${c.usage ?? 'not reported'}` : ''].filter(Boolean).join(' · ')}`);
  }
  for (const a of r.alerts) console.log(`⚠ ${a}`);
  for (const x of off) console.log(`⚠ ${x}: until that is undone, no candidate starts and none is adopted`);
  if (busy) console.log(`⚠ another "botsman regatta" command is working on it now (process ${pid})`);
  if (missing.length) console.log(`⚠ the last command was cut off before it was done with: ${missing.join(', ')}. ${RUN} regatta resume ${t.id} does it`);
  if (existsSync(reportFile(r))) console.log(`report: ${rel(reportFile(r))}`);
  printNext(r);
  return 0;
}

async function regattaResume(ctx: Ctx, t: Task, r: Run): Promise<number> {
  if (r.status === 'pending' || r.status === 'running') mustGoOn(ctx, t, r);
  if (r.status === 'pending') return continueStart(t, r);
  if (r.status === 'running') for (const c of r.candidates.filter(x => !settled(x))) await placeCandidate(t, r, c);
  return regattaStatus(ctx, t, r);
}

// ----- adopt: one candidate becomes the task branch -----
// The commits are picked in a separate worktree first, so a conflict never touches the task's checkout. The task branch
// then moves in one step, a fast-forward to the finished result. The journal in the manifest is written before each step:
//   preparing  nothing happened to the task branch; the copy is thrown away and built again
//   built      the result exists; git has not written a single file of the task's checkout, so whatever is there is the person's
//   moving     git was told to move the branch; it is still where it was (go on) or already at the result (record it)
//   moved      the branch has the commits; the ledger entry may be missing
//   recorded   finished
// So a second run never picks a commit twice: it looks at where the branch is, not at how far the first run got.

function mustFit(ctx: Ctx, t: Task, r: Run, head: string, o: { ours?: string[]; picked?: boolean } = {}) {
  const plan = planFileOf(t), no: string[] = [];
  if (!isAncestor(r.baseline, head)) no.push(`the baseline ${short(r.baseline)} is no longer in ${r.branch}: it was rebased or reset`);
  else if (!o.picked) {
    const other = changedFiles(r.baseline, head).filter(f => f !== plan);
    if (other.length) no.push(`${r.branch} changed since the baseline: ${other.join(', ')}`);
  }
  const there = gitTry(['show', `${head}:./${plan}`]);
  if (planVersion(t) !== r.versions.plan || !there.ok || planTextVersion(there.out) !== r.versions.plan) no.push('the plan is not the one the candidates were built from');
  if (taskVersion(t) !== r.versions.task) no.push('the task is not the one the candidates were built from');
  no.push(...yesGone(t, r), ...closedGates(ctx, t));
  const loose = dirty().tracked.filter(f => f !== plan && !o.ours?.includes(f));
  if (loose.length) no.push(`changes that are not committed: ${loose.join(', ')}`);
  if (no.length) throw new Stop(`nothing was adopted:\n${no.map(x => `  ${x}`).join('\n')}\nThe candidates and their results stay as they are. A new comparison needs a new run.`);
}

// What stands in the task's checkout where the result needs a place, before git has written anything: it is the person's,
// whatever is in it, and also when git ignores it. Files that git knows are covered by mustFit.
type Kind = 'none' | 'file' | 'link' | 'folder' | 'other';
function kindOf(abs: string): Kind {
  try { const x = lstatSync(abs); return x.isFile() ? 'file' : x.isSymbolicLink() ? 'link' : x.isDirectory() ? 'folder' : 'other'; } catch (e: any) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return 'none'; throw e; }
}
function inTheWay(from: string, result: string): string[] {
  const same = renamed(from, result);
  const out = new Set<string>(), known = (f: string) => gitTry(['cat-file', '-t', `HEAD:./${f}`]).out.trim() === 'blob' || same.has(f);
  const gone = new Set(removedFiles(from, result));
  for (const f of changedFiles(from, result).filter(x => !gone.has(x))) {
    const kind = kindOf(join(ROOT, f));
    if (kind === 'folder') {
      const its = filesIn(f).find(x => !known(x));
      if (its) out.add(its);
    } else if (kind !== 'none') { if (!known(f)) out.add(f); }
    // A file, or a link to a folder somewhere else, where the result has a folder.
    else for (let d = posix.dirname(f); d !== '.' && !d.endsWith('..'); d = posix.dirname(d)) if (!['none', 'folder'].includes(kindOf(join(ROOT, d))) && !known(d)) out.add(d);
  }
  return [...out];
}
// Where the disk does not tell "Foo" from "foo", a file that the result renames like this is found under both names, and it is
// the one git knows by the old name. New name → old name.
function renamed(from: string, result: string): Map<string, string> {
  const gone = removedFiles(from, result), out = new Map<string, string>();
  const at = (f: string) => { try { const x = lstatSync(join(ROOT, f), { bigint: true }); return x.isDirectory() ? null : `${x.dev} ${x.ino}`; } catch { return null; } };
  const fold = (f: string) => f.normalize('NFC').toLowerCase();
  const old = new Map(gone.map(f => [fold(f), f]));
  if (old.size) for (const f of changedFiles(from, result)) { const was = old.get(fold(f)); if (was && was !== f && at(f) && at(f) === at(was)) out.set(f, was); }
  return out;
}
const filesIn = (folder: string) => readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true }).filter(x => !x.isDirectory()).map(x => posix.join(folder, relative(join(ROOT, folder), join(x.parentPath, x.name)).split(sep).join('/')));

// Files a cut-off fast-forward was busy with. Git removes the old file, then writes the new one, so a file can be missing,
// complete or cut short. A file cut short is the beginning of the new one, and so may be a file that somebody made after the
// cut-off: nobody can tell ("unsure"), so it is copied aside before the old state is put back. Anything else is somebody's
// own change, also when git ignores the file and "git status" does not list it.
function halfMoved(from: string, result: string): { ours: string[]; foreign: string[]; unsure: string[] } {
  const d = dirty(), changed = new Set([...d.tracked, ...d.untracked]);
  const ours: string[] = [], foreign: string[] = [], unsure: string[] = [], folders: string[] = [];
  const same = renamed(from, result), olds = new Set(same.values());
  for (const f of changedFiles(from, result)) {
    if (olds.has(f) || (same.has(f) && !changed.has(same.get(f)!))) continue;   // one file with two names: looked at once, and only when it is not as it was
    const abs = join(ROOT, f), kind = kindOf(abs);
    if (!changed.has(f) && (kind === 'none' || has('HEAD', f))) continue;
    if (kind === 'none') { ours.push(f); continue; }
    if (kind === 'folder') { folders.push(f); continue; }
    const have = kind === 'file' ? readFileSync(abs) : kind === 'link' ? Buffer.from(readlinkSync(abs)) : null;
    const want = spawnSync('git', ['cat-file', kind === 'link' ? '-p' : '--filters', `${result}:./${f}`], { cwd: ROOT, env: GIT_ENV, maxBuffer: 256 * 1024 * 1024 });
    const whole = !!have && want.status === 0 && want.stdout.equals(have);
    const begun = kind === 'file' && want.status === 0 && want.stdout.subarray(0, have!.length).equals(have!);
    (whole || begun ? ours : foreign).push(f, ...(same.has(f) && (whole || begun) ? [same.get(f)!] : []));
    if (begun && !whole) unsure.push(f);
  }
  // A file that became a folder: git's, unless something else is in it.
  for (const f of folders) {
    (filesIn(f).every(x => ours.includes(x)) ? ours : foreign).push(f);
  }
  return { ours, foreign, unsure };
}

// Copies, before anything is put back over them.
function setAside(r: Run, files: string[]) {
  for (const f of files) {
    const text = readFileSync(join(ROOT, f));
    let to = join(runDir(r), 'saved', f.replace(/\.\.\//g, '_/'));
    for (let i = 1; existsSync(to) && !readFileSync(to).equals(text); i++) to = join(runDir(r), 'saved', `${f.replace(/\.\.\//g, '_/')}.${i}`);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, text);
    console.log(`⚠ ${f} looks like a file that git had only begun to write. In case it is yours, a copy is in ${rel(to)}`);
  }
}
// Removes a folder in which there are only folders. It never removes a file.
function dropEmpty(dir: string) {
  for (const x of readdirSync(dir, { withFileTypes: true })) if (x.isDirectory()) dropEmpty(join(dir, x.name));
  try { rmdirSync(dir); } catch { /* something is in it */ }
}
// The new files go first: one of them may stand where an old folder was, or the other way round.
function putBack(files: string[]) {
  const old = files.filter(f => has('HEAD', f));
  for (const f of files.filter(x => !old.includes(x))) {
    gitTry(['rm', '-q', '--cached', '--ignore-unmatch', '--', f]);
    if (kindOf(join(ROOT, f)) === 'folder') dropEmpty(join(ROOT, f)); else rmSync(join(ROOT, f), { force: true });
    for (let d = dirname(join(ROOT, f)); ; d = dirname(d)) try { rmdirSync(d); } catch { break; }   // folders that are empty now
  }
  for (const f of old) gitDo(['restore', '--source=HEAD', '--staged', '--worktree', '--', f]);
}
const adoptRef = (r: Run) => `refs/heads/regatta/${r.task}/${r.run}/adopt`;
function dropResult(r: Run) { dropCopy(r, 'adopt'); gitTry(['update-ref', '-d', adoptRef(r)]); }

function buildResult(t: Task, r: Run, a: Adoption): string {
  const dir = treeOf(r, 'adopt');
  dropCopy(r, 'adopt');
  addTree(dir, ['--detach', dir, a.from]);
  const pick = gitTry(['cherry-pick', '--allow-empty', `${r.baseline}..${a.source}`], dir);
  if (!pick.ok) {
    const files = dirty(dir).tracked;
    dropCopy(r, 'adopt');
    throw new Stop(`${a.candidate.toUpperCase()} does not apply to ${r.branch}${files.length ? ` (${files.join(', ')})` : ''}: ${pick.err.split('\n')[0]}\nThe task branch was not touched.`);
  }
  const result = headOf(dir);
  const off = changedFiles(result, a.source).filter(f => f !== planFileOf(t));
  const count = Number(gitDo(['rev-list', '--count', `${a.from}..${result}`]).trim());
  if (off.length || count !== a.commits) { dropCopy(r, 'adopt'); throw new Stop(`the picked commits do not add up to ${a.candidate.toUpperCase()} (${off.join(', ') || `${count} of ${a.commits} commits`}). The task branch was not touched.`); }
  gitDo(['update-ref', adoptRef(r), result]);   // keeps the result alive until the task branch has it
  return result;
}

// Words choose a candidate when they name this one and no other: by its number, or by the name of its agent when nobody
// else has it. With a "not" in them it is anybody's guess which one is meant, so the person is asked again.
const SPOKEN: Record<string, string> = { claude: 'клод', opus: 'опус', sonnet: 'сон+ет', haiku: 'хайку', codex: 'кодекс' };
const ORDER = ['first|1st|перв', 'second|2nd|втор', 'third|3rd|трет', 'fourth|4th|четв[её]рт', 'fifth|5th|пят'];
function namedBy(r: Run, c: Cand, words: string): boolean {
  const text = words.toLowerCase().replace(/(?<![\p{L}\p{N}])[сc](?=\d)/gu, 'c').replace(/(?<![\p{L}\p{N}])r\d+\s*\/\s*(?=c?\d)/gu, '');
  const word = (x: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${x})(?![\\p{L}\\p{N}])`, 'u');
  if (word("not|no|none|neither|nor|never|except|don't|doesn't|isn't|(?:any|every|all)\\p{L}* but|не|ни|нет|никого|никакой|кроме").test(text)) return false;
  const nums = [...text.matchAll(/(?<![\p{L}\p{N}])(?:c|(?:№|#|candidate|option|number|variant|кандидат\p{L}*|вариант\p{L}*|номер\p{L}*)\s*[№#]?)0*(\d+)(?![\p{L}\p{N}])/gu)].map(x => Number(x[1]));
  // "2", "take 2", "беру второй": a bare number counts only when it is all that is said.
  const only = text.match(/^[^\p{L}\p{N}]*(?:(?:i|we|will|ok|yes|yeah|take|pick|choose|adopt|go|with|the|да|ок|давай|беру|берём|берем|бери|возьми|возьмём|возьмем|выбираю|пусть|будет|хочу)[^\p{L}\p{N}]+)*([\p{L}\p{N}]+)(?:-?[йя])?(?:\s+(?:one|candidate|option|variant|вариант\p{L}*|кандидат\p{L}*))?[^\p{L}\p{N}]*$/u)?.[1] ?? '';
  if (/^\d+$/.test(only)) nums.push(Number(only)); else { const i = ORDER.findIndex(x => new RegExp(`^(?:${x})\\p{L}{0,3}$`, 'u').test(only)); if (i >= 0) nums.push(i + 1); }
  const names = (x: Cand) => (x.agent ?? '').toLowerCase().split(/[^\p{L}]+/u).filter(y => y.length > 2 && !['agent', 'pro', 'max', 'mini', 'min', 'fast', 'high', 'low', 'latest', 'preview', 'code', 'coder', 'large', 'small', 'model', 'deep', 'best'].includes(y));
  const meant = r.candidates.filter(x => nums.includes(Number(x.id.slice(1))) || names(x).some(n => r.candidates.every(y => y === x || !names(y).includes(n)) && word(SPOKEN[n] ? `${n}|${SPOKEN[n]}\\p{L}{0,3}` : n).test(text)));
  return meant.length === 1 && meant[0] === c && nums.every(n => r.candidates.some(x => Number(x.id.slice(1)) === n));
}
async function regattaAdopt(ctx: Ctx, t: Task, r: Run, c: Cand): Promise<number> {
  const by = optVal('--by'), words = optVal('--words');
  let a = r.adoption;
  const early = !!a && ['preparing', 'built'].includes(a.phase);   // the task branch and its files are as they were
  if (a && a.candidate !== c.id && !early) throw new Stop(`${a.candidate.toUpperCase()} is the adopted candidate of ${r.run} (${a.phase}). ${a.phase === 'recorded' ? '' : 'Finish that first'}`.trim());
  if (a?.phase === 'recorded') { dropResult(r); console.log(`${label(c)} is already adopted as ${short(a.result)}. Nothing to do.`); printNext(r); return 0; }
  if (a && a.candidate !== c.id) { a = r.adoption = null; saveRun(r); dropResult(r); }
  if (currentBranch() !== r.branch) throw new Stop(`this checkout is on ${currentBranch()}, and ${r.run} belongs to ${r.branch}`);
  const busy = unfinishedGit();
  if (busy) throw new Stop(`${busy} is not finished in this checkout. Finish or abort it first: adopt does not touch it`);
  const lock = resolve(ROOT, gitDo(['rev-parse', '--git-path', 'index.lock']).trim());
  for (let i = 0; existsSync(lock); i++) { if (i > 40) throw new Stop(`git left ${lock}, or another git command is running. When none is, delete that file and run adopt again: it goes on from where it stopped`); sleep(50); }

  if (!a) {
    if (r.status !== 'passed') throw new Stop(`${r.run} is ${r.status}${r.status === 'evaluating' ? ': the evaluation comes first' : ''}`);
    if (c.status !== 'passed') throw new Stop(`${label(c)} ${c.status === 'failed' ? `failed (${c.reasons.join('; ')})` : `is ${c.status}`}, so it cannot be adopted`);
    if (!by?.trim() || !words?.trim()) throw new Stop(`choosing is up to the person: adopt ${t.id} ${ref(r, c)} --by "<who chose>" --words "<what they said>"`);
    if (!namedBy(r, c, words)) throw new Stop(`"${oneLine(words)}" does not say which one candidate it is: a yes to a comparison is no choice, and "not this one" leaves room for a mistake. Ask "Which one do you take: ${eligible(r).map(label).join(', ')} or none?", and record the answer that names ${label(c)}`);
    if (!shaOf(c.commit!)) throw new Stop(`the commit ${short(c.commit)} of ${label(c)} is gone from this repository`);
    // Somebody may have picked the commits by hand.
    const marks = gitDo(['cherry', headOf(), c.commit!, r.baseline]).split('\n').filter(Boolean);
    const there = marks.filter(x => x.startsWith('-')).length;
    if (there && (there < marks.length || changedFiles(headOf(), c.commit!).some(f => f !== planFileOf(t)))) throw new Stop(`${there} of ${marks.length} commits of ${label(c)} are already on ${r.branch}, picked by hand. Nothing was changed: finish that by hand, or undo it and adopt again`);
    mustFit(ctx, t, r, headOf(), { picked: there > 0 });
    a = r.adoption = { candidate: c.id, by: oneLine(by), words: oneLine(words), at: nowStamp(), from: headOf(), source: c.commit!, commits: marks.length, result: there ? headOf() : null, phase: there ? 'moved' : 'preparing' };   // picked by hand: only the record is missing
    saveRun(r);
  }
  for (let turn = 0; a.phase !== 'moved'; turn++) {
    if (turn > 3) throw new Stop(`${r.branch} keeps moving. Stop what commits to it, then run adopt again`);
    const head = headOf();
    if (a.phase === 'preparing') {
      try { mustFit(ctx, t, r, head); a.from = head; a.result = buildResult(t, r, a); } catch (e) { r.adoption = null; saveRun(r); throw e; }
      a.phase = 'built'; saveRun(r);
    }
    if (isAncestor(a.result!, head)) {
      // In "built" it was not this command that moved the branch: somebody merged the prepared commits by hand.
      if (a.phase === 'built') try { mustFit(ctx, t, r, head, { picked: true }); } catch (e) { r.adoption = null; saveRun(r); dropResult(r); throw e; }
      a.phase = 'moved'; break;
    }
    const known = !!shaOf(a.result!);
    // What a cut-off fast-forward left goes first, whatever happens next: nobody else would know where it came from.
    let left = { ours: [] as string[], unsure: [] as string[] };
    if (known && a.phase === 'moving') {
      const { foreign, ...rest } = halfMoved(a.from, a.result!);
      if (foreign.length) throw new Stop(`these files are in ${label(c)} and also have your own changes here, or git ignores them: ${foreign.join(', ')}. Nothing was overwritten. Move them away, then run adopt again`);
      left = rest;
    }
    // The plan or the branch may have changed since the first run. Then this adoption is over, and the branch stays as it was.
    let stop: unknown = null;
    if (known && head === a.from) try { mustFit(ctx, t, r, head, { ours: left.ours }); } catch (e) { stop = e; }
    setAside(r, left.unsure); putBack(left.ours);
    if (stop) { r.adoption = null; saveRun(r); dropResult(r); throw stop; }
    if (head !== a.from || !known) { a.phase = 'preparing'; a.result = null; saveRun(r); continue; }   // the branch got other commits meanwhile: build on those
    a.phase = 'built'; saveRun(r);
    const way = inTheWay(a.from, a.result!);
    if (way.length) throw new Stop(`${label(c)} has files of its own where these are now: ${way.join(', ')}. Nothing was overwritten. Move or delete them, then run adopt again`);
    a.phase = 'moving'; saveRun(r);
    const ff = gitTry(['merge', '-q', '--ff-only', '--no-overwrite-ignore', a.result!]);
    if (headOf() !== a.result) throw new Stop(`the task branch did not move to the result: ${ff.err}\nNothing is lost. Fix what git names and run adopt again`);
    a.phase = 'moved';
  }
  saveRun(r);
  const entry = `adopted ${label(c)}`, plan = readFileSync(planPath(t), 'utf8');
  if (!inLedger(r, plan, entry)) {
    // The calls the candidate made become rulings of the task, so the done gate asks for a decision behind each architectural one.
    const n = Math.max(0, ...parsePlan(plan, planPath(t)).rulings.map(x => x.n));
    addToLedger(planPath(t), `- ${nowStamp()} · regatta ${r.run} · ${entry} · ${a.source} as ${a.result} · by ${a.by} · "${a.words}"${signed(r)}`, ...c.rulings.map((x, i) => `- **R${n + 1 + i}** · ${x.architectural ? 'architectural' : 'local'} · ${today()} · ${x.text}`));
  }
  a.phase = 'recorded'; r.status = 'adopted'; c.status = 'adopted';
  saveRun(r);
  dropResult(r);
  await settle(t, r);
  console.log(`${label(c)} is on ${r.branch}: ${a.commits} commit(s), now at ${short(a.result)}. The ledger entry in ${planFileOf(t)} is not committed yet.`);
  printNext(r);
  return 0;
}

// ----- cancel and clean -----

async function regattaCancel(t: Task, r: Run): Promise<number> {
  const a = r.adoption;
  if (a?.phase === 'recorded') throw new Stop(`${r.run} is adopted: undo it with git if you must, a cancel would not`);
  if (a && (a.phase === 'moved' || (a.result && isAncestor(a.result, shaOf(`refs/heads/${r.branch}`) ?? a.from)))) throw new Stop(`${a.candidate.toUpperCase()} is already on ${r.branch}, only the record is missing: finish that first (${RUN} regatta adopt ${t.id} ${r.run}/${a.candidate.toUpperCase()})`);
  if (a?.phase === 'moving' && currentBranch() === r.branch) { const { ours, unsure } = halfMoved(a.from, a.result!); setAside(r, unsure); putBack(ours); }
  if (a) dropResult(r);
  if (!isOpen(r)) throw new Stop(`${r.run} is already ${r.status}`);
  const running = r.candidates.filter(c => c.status === 'running' && !c.agent);
  for (const c of r.candidates) if (!settled(c) || c.status === 'evaluating') { c.status = 'cancelled'; c.settled_at = new Date().toISOString(); }
  r.status = 'cancelled'; r.adoption = null;
  saveRun(r); await settle(t, r);
  for (const c of r.candidates) if (c.agent && c.attempts) { sweep(copyOf(r, c), c.started_at); removeAll(tmpOf(r, c.id)); }
  console.log(`${r.run} is cancelled. Worktrees, branches and results are kept: ${RUN} regatta clean ${t.id} lists them.`);
  if (running.length) console.log(`⚠ This script cannot stop agents. Stop those of ${running.map(label).join(', ')} in your host, if it can; their test commands are refused from now on.`);
  return 0;
}

function regattaClean(t: Task): number {
  const yes = args.includes('--yes'), force = args.includes('--force');
  const doing: { what: string; run: () => void }[] = [], kept: string[] = [];
  for (const n of runNames(t.id)) {
    const r = readRun(t.id, n);
    if (isOpen(r)) { kept.push(`${n} is ${r.status}: adopt or cancel it first`); continue; }
    for (const c of r.candidates) {
      const dir = treeOf(r, c.id), tip = shaOf(`refs/heads/${c.branch}`);
      let head: string | null = null;
      if (c.agent && existsSync(copyOf(r, c)) && existsSync(markOf(r, c.id))) {
        let left: string[];
        try { left = inCopy(r, c, true).files; } catch (e) { if (!(e instanceof Stop)) throw e; kept.push(`${rel(copyOf(r, c))}: nobody can tell whether all of it was taken over (${oneLine(e.message)}). Look at it and delete it yourself`); continue; }
        if (left.length) { kept.push(`${rel(copyOf(r, c))} has work of its agent that was never taken over: ${left.slice(0, 5).join(', ')}${left.length > 5 ? ` and ${left.length - 5} more` : ''}. Keep what you need and delete the folder yourself`); continue; }
      }
      if (existsSync(dir) && !existsSync(markOf(r, c.id)) && halfMade(dir)) doing.push({ what: `remove ${rel(dir)}, which was never finished`, run: () => dropTree(dir) });
      else if (existsSync(dir)) {
        const at = gitTry(['rev-parse', 'HEAD'], dir);
        if (!at.ok) { kept.push(`${rel(dir)} is no git worktree any more, so nobody can tell what is in it. Look at it and delete it yourself`); continue; }
        head = at.out.trim();
        const d = dirty(dir), files = [...d.tracked, ...d.untracked];
        if (files.length) { kept.push(`${rel(dir)} has work that is not committed: ${files.join(', ')}. Commit it or delete the folder yourself`); continue; }
      }
      // Commits nobody submitted: on the branch, or in the worktree without a branch.
      const loose = [...new Set([tip, head])].filter((x): x is string => !!x && x !== c.commit && !isAncestor(x, r.baseline) && !(c.commit && isAncestor(x, c.commit)));
      if (loose.length && !force) { kept.push(`${label(c)} of ${n} has commits that were never submitted (${loose.map(short).join(', ')}). --force removes them too`); continue; }
      if (head) doing.push({ what: `remove ${rel(dir)}${head !== tip ? ` (at ${short(head)}, on no branch)` : ''}`, run: () => { gitDo(['worktree', 'remove', dir]); rmSync(markOf(r, c.id), { force: true }); } });
      if (c.agent && existsSync(copyOf(r, c))) doing.push({ what: `remove ${rel(copyOf(r, c))}`, run: () => removeAll(copyOf(r, c)) });
      if (tip) doing.push({ what: `delete branch ${c.branch} (${short(tip)})`, run: () => { forgetTree(dir); gitDo(['branch', '-q', '-D', c.branch]); } });
    }
    const copies = ['base', ...r.candidates.map(c => c.id)].map(x => `check-${x}`);
    if (yes) for (const w of [...copies, 'adopt']) forgetTree(treeOf(r, w));   // git still lists a copy whose folder somebody removed
    for (const w of copies) if (existsSync(treeOf(r, w))) doing.push({ what: `remove ${rel(treeOf(r, w))}`, run: () => dropCopy(r, w) });
    if (existsSync(join(runDir(r), 'cache'))) doing.push({ what: `remove ${rel(join(runDir(r), 'cache'))}`, run: () => rmSync(join(runDir(r), 'cache'), { recursive: true, force: true }) });
  }
  for (const n of ideaRounds(t.id)) {
    const r = readRun(t.id, n);
    if (r.status === 'running') { kept.push(`${n}, a round of ideas, is not finished: go on with it, or cancel it`); continue; }
    for (const c of r.candidates) if (existsSync(copyOf(r, c))) doing.push({ what: `remove ${rel(copyOf(r, c))}, the experiment behind ${ideaNo(c).toLowerCase()} of ${n}`, run: () => removeAll(copyOf(r, c)) });
  }
  if (!doing.length) console.log(`Nothing to clean for ${t.id}.`);
  else { console.log(yes ? 'Cleaning up:' : 'This would clean up (nothing is changed yet):'); for (const d of doing) { if (yes) d.run(); console.log(`  ${d.what}`); } }
  for (const k of kept) console.log(`  kept: ${k}`);
  if (doing.length) console.log(yes ? 'Manifests, reports and logs stay. A deleted branch can be brought back with "git branch NAME SHA" until git collects it.' : '\nRun it again with --yes to do it.');
  return 0;
}

// ----- agents the script starts itself -----
// `regatta run` does for each candidate what a session does by hand: begin, let the agent work, submit. It calls the same
// commands for that, so a run looks the same whoever started its agents, and a run that was cut off goes on the same way.
//
// Such an agent never sees the repository. It works in a small one of its own, with the baseline and a little history, so
// it cannot look at another candidate's branch or break the person's git folder. What it leaves there becomes one commit on
// the branch of the candidate. The agent may have changed any git folder in its copy, and a setting in one can name a
// program. So the script looks at the files through a git folder of its own, which has no settings at all: not the agent's,
// and not the person's either, because the copy was made without them. Files kept by a filter, such as Git LFS, are there
// the way git stores them.

const copyOf = (r: Run, c: Cand) => join(runDir(r), 'copies', c.id);
const deskOf = (r: Run, c: Cand) => join(runDir(r), 'agents', c.id);   // its text, its settings, its report, the script's git folder
const gitOf = (r: Run, c: Cand) => join(deskOf(r, c), 'git');
const REPORT = 'REGATTA-REPORT.json';
const NO_SETTINGS = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
function makeCopy(r: Run, c: Cand) {
  const dir = copyOf(r, c), own = gitOf(r, c), init = ['init', '-q', `--object-format=${gitDo(['rev-parse', '--show-object-format']).trim()}`, '-b', 'work'];
  removeAll(dir); removeAll(own);   // without its mark it was never handed to an agent
  mkdirSync(dir, { recursive: true }); mkdirSync(own, { recursive: true });
  const top = gitDo(['rev-parse', '--show-toplevel']).trim();
  gitDo(init, dir, NO_SETTINGS);
  gitDo(['-c', 'protocol.version=2', 'fetch', '-q', '--no-tags', '--depth', '20', pathToFileURL(top).href, r.baseline], dir, NO_SETTINGS);
  gitDo(['reset', '-q', '--hard', 'FETCH_HEAD'], dir, NO_SETTINGS);
  for (const [k, v] of [['user.name', 'candidate'], ['user.email', 'candidate@localhost']]) gitDo(['config', k, v], dir, NO_SETTINGS);
  gitDo(init, dir, { ...NO_SETTINGS, GIT_DIR: own, GIT_WORK_TREE: dir });
  // What the person's own settings ignore everywhere, such as .DS_Store, is ignored on both sides.
  const list = gitTry(['config', '--path', '--get', 'core.excludesFile']).out.trim() || join(process.env.XDG_CONFIG_HOME || join(HOME, '.config'), 'git/ignore');
  let ignored = '';
  try { ignored = readFileSync(list, 'utf8'); } catch { /* there is none */ }
  for (const g of [join(dir, '.git'), own]) { mkdirSync(join(g, 'info'), { recursive: true }); appendFileSync(join(g, 'info/exclude'), `\n${ignored}\n`); }
}
// Git would go into a repository inside the copy, and follow what is set there. Its files belong to the work, its git folder
// does not. And what the script cannot read, it cannot take.
function openUp(dir: string, keep?: string[], top = true) {
  for (const x of readdirSync(dir, { withFileTypes: true })) {
    const f = join(dir, x.name);
    if (x.name.toLowerCase() === '.git') { if (top) continue; if (keep) keep.push(f); else removeAll(f); continue; }
    if (!x.isDirectory() && !x.isFile()) continue;
    const mode = lstatSync(f).mode, need = x.isDirectory() ? 0o700 : 0o400;
    if ((mode & need) !== need) chmodSync(f, (mode & 0o777) | need);
    if (x.isDirectory()) openUp(f, keep, false);
  }
}
// The copy as git would store it, against the last commit of its candidate. "look" takes nothing away from it.
function inCopy(r: Run, c: Cand, look = false): { tip: string; tree: string; files: string[] } {
  const dir = copyOf(r, c), tip = shaOf(`refs/heads/${c.branch}`) ?? c.commit ?? r.baseline, objects = resolve(ROOT, gitDo(['rev-parse', '--git-path', 'objects']).trim());
  const git = (...a: string[]) => gitDo(['-c', 'diff.ignoreSubmodules=all', '-c', 'submodule.recurse=false', ...a], dir, { ...NO_SETTINGS, GIT_DIR: gitOf(r, c), GIT_WORK_TREE: dir, GIT_OBJECT_DIRECTORY: objects });
  const gits: string[] = [];
  openUp(dir, look ? gits : undefined);
  if (gits.length) return { tip, tree: '', files: gits.map(f => relative(dir, f)) };
  // The copy has only the empty folder of a submodule, and git does not look at what somebody writes there.
  for (const l of nul(git('ls-tree', '-r', '-z', tip))) if (l.startsWith('160000 ')) {
    const f = l.slice(l.indexOf('\t') + 1), x = join(dir, f);
    if (existsSync(x) && (!statSync(x).isDirectory() || readdirSync(x).length)) throw new Stop(`${f} is a submodule, and there are files in it, which a commit of this repository cannot hold`);
  }
  git('read-tree', tip);
  git('add', '-A');
  git('rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...new Set([REPORT, projectPrefix() + REPORT]));
  const tree = git('write-tree').trim();
  return { tip, tree, files: nul(git('diff-tree', '-r', '-z', '--name-only', '--no-renames', tip, tree)) };
}
// The report of an agent, from the top of its copy or of the project in it. Only a real file counts: a link could name one
// of the person's.
function takeReport(r: Run, c: Cand, keep = false) {
  for (const f of new Set([REPORT, projectPrefix() + REPORT])) {
    const x = join(copyOf(r, c), f), is = linkOn(copyOf(r, c), f) ? undefined : lstatSync(x, { throwIfNoEntry: false });
    if (!is) continue;
    if (is.isFile() && is.size < 1e6) try { put(join(deskOf(r, c), 'report.json'), redact(r, readFileSync(x, 'utf8'))); } catch { /* it closed the file: then there is no report */ }
    if (!keep) removeAll(x);
  }
}
// What lies in the copy, as a commit on the branch of the candidate; null when there is nothing. The agent has ended.
function takeOver(t: Task, r: Run, c: Cand): string | null {
  const dir = treeOf(r, c.id);
  takeReport(r, c);
  const { tip, tree, files } = inCopy(r, c);
  let head = tip;
  if (files.length) {
    // The agent was stopped at its deadline, so everything here was made in time, also when this commit comes later.
    const when = new Date(Math.min(Date.now(), +new Date(c.deadline!) - 1000)).toISOString();
    head = gitDo(['commit-tree', tree, '-p', tip, '-m', `${t.id}: ${t.title}`], ROOT, { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when }).trim();
  }
  if (existsSync(dir)) gitDo(['reset', '-q', '--hard', head], dir); else gitDo(['update-ref', `refs/heads/${c.branch}`, head, tip]);
  return head === r.baseline ? null : head;
}

function workOrder(t: Task, r: Run, c: Cand): string {
  const read = (f: string) => readFileSync(join(runDir(r), f), 'utf8').trim(), at = projectPrefix();
  const o = [`# ${t.id} · ${t.title}`, ''];
  o.push('You build one implementation of a task. Other agents may be building the same task from the same commit, and you do not know what they do. A script checks what you leave, and an evaluator you never meet compares the results. You do not grade yourself. Nobody answers questions while you work.', '');
  o.push('## How you work here', '');
  o.push(`- **Your folder is your world.** You are in \`${copyOf(r, c)}\`, a copy of the repository made for you.${at ? ` The project is in \`${at}\`; paths below start from there.` : ''} Your settings close everything around it. A refusal is meant: do not look for a way around it.`);
  o.push(`- **Time:** ${r.settings.timeout_s} s from now. Then you are stopped, and the files count as they are at that moment. Keep them working, and end as soon as you are done.`);
  o.push('- **Run tests, builds and servers directly.** The variables of your shell already point to a database, a port and a temp folder of your own where the project uses them. There is no internet, so nothing can be installed.');
  o.push(`- **You do not commit.** Every file that is here when you end is taken over, except the ones git ignores. Look at them with \`git status\` and \`git diff\`, and leave nothing that does not belong to the solution.`);
  o.push('- **Do not touch what decides.** The files listed below stay as they are, even when you think they are wrong: say so in your report.');
  o.push('- **What is fixed is fixed.** If the task cannot be built within it, stop and say why in your report.');
  o.push('- **Test first**, for your own code too, in new files. Your tests are read; they do not replace the shared ones.');
  o.push(`- Read \`CLAUDE.md\` or \`AGENTS.md\`, if there is one, for the rules of the project. Read the code you will change and its callers before you choose an approach. When the checks pass, read your whole diff once and simplify it.`, '');
  o.push(...terms(r, c));
  o.push('## Your report', '', `Before you end, write \`${join(copyOf(r, c), REPORT)}\`:`, '', '```json', '{', '  "approach": "<two or three sentences: how it works and why this way>",', '  "tests": ["<command> → <result>"],', '  "rulings": [{ "text": "<a call the plan did not settle, and why>", "architectural": false }],', '  "concerns": ["<doubts, limits, anything a reader should know>"]', '}', '```', '', '`architectural` is true when the call changes a module boundary, a table, a contract, a pattern others follow, or anything another task will meet.', '');
  o.push('---', '', read('brief.md'), '', '---', '', read('plan.md'), '');
  return o.join('\n');
}

const runnerLock = (r: Run) => join(runDir(r), 'runner');
const runner = (r: Run) => { const pid = lockHolder(runnerLock(r)); return pid && alive(pid) ? pid : 0; };
// One start of one agent, in its fence and with the environment of its candidate.
async function letWork(r: Run, c: Cand, crew: Crew): Promise<{ said: Said; stopped: string }> {
  const p = crew.agent.program, files = deskOf(r, c), copy = realpathSync(copyOf(r, c));   // a sandbox compares real paths
  // The others may come later than this one starts.
  const run = dirname(dirname(copy)), task = dirname(dirname(run)), later = (names: string[], k: string) => [1, 2, 3].map(i => join(dirname(run), `${k}${Number(names.at(-1)?.slice(1) ?? 0) + i}`));
  const beside = [...r.candidates.filter(x => x !== c).flatMap(x => [join(dirname(copy), x.id), tmpOf(r, x.id)]), ...['worktrees', 'candidates', 'agents', 'logs', 'hidden', 'compare', 'cache', 'ready', 'at-work', 'manifest.json', 'evaluation-pack.md', 'evaluation.json', 'report.md', 'ideas.md'].map(x => join(run, x)),
    ...later(runNames(r.task), 'r'), ...later(ideaRounds(r.task), 'i'), join(task, 'hidden'), ...['.env', '.env.local'].map(x => join(realpathSync(ROOT), x))];
  put(join(files, 'prompt.md'), `${c.attempts > 1 ? 'An earlier start of you was cut off. What it left is in your folder: read it with "git status" and "git diff", and go on from there.\n\n' : ''}${readFileSync(join(runDir(r), 'candidates', `${c.id}.md`), 'utf8')}`);
  const { ran, stopped } = await whileAtWork(r, c, (l, limit) => {
    const env: NodeJS.ProcessEnv = { ...agentEnv(p), ...l.env, HOME: process.env.HOME, XDG_CACHE_HOME: join(l.env.TMPDIR!, 'cache'), ...(crew.agent.name === 'claude' ? { CLAUDE_CODE_TMPDIR: l.env.TMPDIR } : {}) };
    mkdirSync(env.XDG_CACHE_HOME!, { recursive: true });
    return shell(`${p.line(crew.agent.bin, crew.model, { home: copy, ...around(), later: beside, files })} < ${shq(join(files, 'prompt.md'))}`, { cwd: copy, env, follow: true, ...limit });
  }, true);
  sweep(copy, candOf(readRun(r.task, r.run), c.id).started_at);   // what left its parent at once, between two looks
  put(join(runDir(r), 'logs', `${c.id}-agent-${c.attempts}.log`), redact(r, ran.out));
  const said = p.hear(ran.out), clean = (x: string) => redact(r, x);
  return { said: { text: clean(said.text), usage: said.usage, model: clean(said.model), error: stopped ? '' : clean(said.error || (ran.code ? `exit ${ran.code}: ${tail(ran.out, 2)}` : '')) }, stopped };
}

async function regattaRun(t: Task, r: Run): Promise<number> {
  if (r.status !== 'running') throw new Stop(`${r.run} is ${r.status}, so no agent has anything to do in it`);
  if (!r.candidates.some(c => c.agent)) throw new Stop(`the agents of ${r.run} are started by your session. To let this script start them, name them at the start: ${RUN} regatta ${t.id} --with claude:opus,codex`);
  const free = takeLock(runnerLock(r), pid => `${r.run} is being run already (process ${pid}). If that process is something else, delete ${rel(runnerLock(r))}`);
  process.on('exit', free);
  const fresh = () => readRun(t.id, r.run), again = (id: string) => candOf(fresh(), id);
  const say = (c: Cand, what: string) => console.log(`${nowStamp().slice(11)} ${label(c)} ${c.agent}: ${what}`);
  // The steps of a run, by the commands of this script. They change the manifest one after another.
  let queue: Promise<unknown> = Promise.resolve();
  const step = (...a: string[]): Promise<Ran> => {
    const next = queue.then(() => shell([process.execPath, SCRIPT, 'regatta', ...a].map(shq).join(' '), { cwd: ROOT, env: { ...process.env, BOTSMAN_PATIENT: '1' }, timeoutMs: 2 ** 31 - 1 }));
    queue = next.catch(() => {});
    return next;
  };
  const waiting = r.candidates.filter(x => x.agent && !settled(x)), found = await lineup(waiting.map(c => c.agent).join(','));
  const crews = new Map(waiting.map((c, i) => [c.id, found[i]]));
  await mustFitIn(found.map(x => x.agent));

  const one = async (id: string) => {
    let last: Said = NO_WORDS, stopped = '';
    const uses: string[] = [];
    for (;;) {
      let c = again(id);
      if (settled(c)) return;
      if (c.status === 'running') sweep(copyOf(r, c), c.started_at);   // an earlier "run" was cut off
      const gone = overdue(c) || (c.status === 'running' && c.attempts >= MAX_ATTEMPTS);   // its agent is, and what it left counts
      if (!gone) {
        const begun = await step('begin', t.id, ref(r, c), ...(c.status === 'running' ? ['--again'] : []), '--model', c.agent!);
        if (begun.code !== 0) throw new Stop(`${label(c)} could not start:\n${tail(begun.out)}`);
        c = again(id);
        say(c, `started${c.attempts > 1 ? ' once more' : ''}, until ${c.deadline!.slice(11, 16)} UTC`);
        ({ said: last, stopped } = await letWork(fresh(), c, crews.get(id)!));
        if (last.usage) uses.push(last.usage);
      }
      r = fresh(); c = candOf(r, id);
      let sha: string | null = null, lost = '';
      try { sha = takeOver(t, r, c); } catch (e) { if (!(e instanceof Stop)) throw e; lost = `what its agent left could not be taken over: ${oneLine(e.message).slice(0, 400)}. It is in ${rel(copyOf(r, c))}`; }
      if (settled(c)) { say(c, `${c.status}${sha ? `; what it left is on ${c.branch}` : ''}`); return; }
      if (!sha && !lost && last.error && c.attempts < MAX_ATTEMPTS && !overdue(c)) { say(c, `ended with an error and left nothing: ${oneLine(last.error).slice(0, 300)}`); continue; }
      const file = join(deskOf(r, c), 'report.json'), model = last.model ? ['--model', `${c.agent}, ${last.model}`] : [], used = uses.length ? ['--usage', uses.join('; then ')] : [], trouble = last.error ? ['--trouble', oneLine(redact(r, last.error)).slice(0, 300)] : [];
      const told = reportOf(file, last);
      put(file, JSON.stringify(told, null, 2) + '\n');
      const done = sha ? await step('submit', t.id, ref(r, c), '--commit', sha, '--report', file, ...model, ...used, ...trouble)
        : await step('submit', t.id, ref(r, c), ...(lost ? ['--failed', lost] : overdue(c) ? ['--timed-out'] : ['--failed', last.error ? `its agent ended with an error: ${oneLine(redact(r, last.error)).slice(0, 300)}` : `its agent ended without changing a file. It said: ${oneLine(told.approach).slice(0, 500) || 'nothing'}`]), ...model, ...used, ...trouble);
      if (done.code !== 0) throw new Stop(`the result of ${label(c)} could not be taken:\n${tail(done.out)}`);
      c = again(id);
      say(c, `${sha ? `done${stopped ? ' (its time was over)' : ''}, ${short(c.commit)}` : c.reasons.at(-1) ?? c.status}${last.usage ? `. ${last.usage}` : ''}`);
      return;
    }
  };
  const busy = new Map<string, Promise<void>>(), failed: string[] = [];
  for (;;) {
    const now = fresh(), open = now.candidates.filter(c => c.agent && !settled(c) && !busy.has(c.id));
    const next = now.status !== 'running' || failed.length ? undefined : open.find(c => c.status === 'running') ?? (now.candidates.filter(c => c.status === 'running' || busy.has(c.id)).length < now.settings.parallel ? open[0] : undefined);
    if (next) { busy.set(next.id, one(next.id).catch(e => { if (!(e instanceof Stop)) throw e; failed.push(e.message); }).finally(() => busy.delete(next.id))); continue; }
    if (!busy.size) break;
    await Promise.race(busy.values());
  }
  for (const m of failed) console.error(m);
  free();
  printNext(fresh());
  return failed.length ? 1 : 0;
}
// What an agent wrote about its work, or its last words when the file is missing or cannot be read. Only what has the right
// shape is taken: a slip in a report must not cost the work.
function reportOf(file: string, said: Said): { approach: string; tests: string[]; concerns: string[]; rulings: object[] } {
  let x: any = null;
  try { x = JSON.parse(readFileSync(file, 'utf8')); } catch { /* none, or not JSON */ }
  const texts = (v: unknown) => (Array.isArray(v) ? v.filter(y => typeof y === 'string' && y.trim()) : []);
  return {
    approach: typeof x?.approach === 'string' && x.approach.trim() ? x.approach : said.text.slice(-2000), tests: texts(x?.tests), concerns: texts(x?.concerns),
    rulings: (Array.isArray(x?.rulings) ? x.rulings : []).filter((y: any) => typeof y?.text === 'string' && y.text.trim()).map((y: any) => ({ text: y.text, architectural: y.architectural === true })),
  };
}

// ----- ideas: before there is a plan -----
// The way to solve a task is the choice that matters most, and it is made before the plan. Here several agents get the
// problem and no solution. Each looks for a way, tries its riskiest part in a small experiment and writes one page. Nothing
// of their code is taken: the person chooses an idea, and it goes into the plan. A round is a run like the others on disk,
// called i1, i2, and the commands for candidates do not see it.

const ideaRounds = (task: string) => (existsSync(runsDir(task)) ? readdirSync(runsDir(task)).filter(n => /^i\d+$/.test(n) && existsSync(join(runsDir(task), n, 'manifest.json'))).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))) : []);
const lastIdeas = (task: string): Run | null => { const n = ideaRounds(task).at(-1); return n ? readRun(task, n) : null; };
const ideasLock = (task: string) => join(runsDir(task), 'ideas');
const ideasFile = (r: Run) => join(runDir(r), 'ideas.md');
const ideaNo = (c: Cand) => `Idea ${Number(c.id.slice(1))}`;
interface Idea { title: string; cause: string; how: string; tried: string[]; costs: string[]; risks: string[]; dropped: string[]; checks: string[] }

function ideaOrder(t: Task, r: Run, c: Cand, problem: string): string {
  const at = projectPrefix(), o = [`# Find a way · ${t.id} · ${t.title}`, ''];
  o.push('You look for the best way to solve the problem below. You do not build it: somebody else will, after a person has compared your idea with those of others, whom you do not know. A plain idea with proof beats a clever one without. Nobody answers questions while you work.', '');
  o.push('## How you work here', '');
  o.push(`- You are in \`${copyOf(r, c)}\`, a copy of the repository made for you.${at ? ` The project is in \`${at}\`.` : ''} Change and break in it what you like: nothing of it is taken over. Your settings close everything around it, and there is no internet. A refusal is meant: do not look for a way around it.`);
  o.push('- The variables of your shell point to a database, a port and a temp folder of your own where the project uses them.');
  o.push(`- **Time:** ${r.settings.timeout_s} s from now, then you are stopped. Write \`${REPORT}\` as soon as you have a first idea, and improve it: without that file your time was for nothing.`, '');
  o.push('## What to do', '');
  o.push('1. Find out what really causes the problem, with numbers or a failing case, not from the names of functions.');
  o.push('2. Think of at least three ways that differ in how they work, not in details. One of them should make the problem go away instead of making it smaller. Choose one.');
  o.push('3. Try the part of it that is most likely to fail, in a small experiment here. Compare its answers with those of today\'s code on inputs that differ in kind: empty, broken, very large, changed while it is read. If it is slow or wrong, look for the reason before you drop the idea: it is often one line and not the way. Keep the experiment in the folder `experiment/` here, with a line on how to run it: a person may want to see it for themselves.');
  o.push(`4. Write \`${join(copyOf(r, c), REPORT)}\`. Plain words and short sentences, for a person who knows the project and not your experiment. At most five entries in each list, the most important first:`, '');
  o.push('```json', '{', '  "title": "<the idea in at most ten words>",', '  "cause": "<what causes the problem, and how you know>",', '  "how": "<how it works, in at most six sentences>",', '  "tried": ["<what you tried → what came out, with numbers>"],', '  "costs": ["<what gets harder, slower or bigger: code, memory, writes, upkeep>"],', '  "risks": ["<what could still go wrong, and what you did not check>"],', '  "dropped": ["<another way → why not>"],', '  "checks": ["<a test that a real implementation has to pass, also one that would catch it when it is wrong>"]', '}', '```', '');
  o.push('---', '', '# The problem', '', ...(problem ? [problem.trim(), '', '---', ''] : []), readFileSync(join(runDir(r), 'brief.md'), 'utf8').trim(), '');
  return o.join('\n');
}
function ideaOf(r: Run, c: Cand): Idea | null {
  let x: any;
  try { x = JSON.parse(readFileSync(join(deskOf(r, c), 'report.json'), 'utf8')); } catch { return null; }
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : ''), texts = (v: unknown) => (Array.isArray(v) ? v.map(text).filter(Boolean) : text(v) ? [text(v)] : []);
  return text(x?.title) && text(x?.how) ? { title: oneLine(text(x.title)), cause: text(x.cause), how: text(x.how), tried: texts(x.tried), costs: texts(x.costs), risks: texts(x.risks), dropped: texts(x.dropped), checks: texts(x.checks) } : null;
}
function writeIdeas(t: Task, r: Run) {
  const o = [`# Ideas ${r.run} · ${t.id} · ${t.title}`, '', `From \`${r.baseline}\` on \`${r.branch}\`. Each agent worked alone, for at most ${r.settings.timeout_s} s. The numbers are their own: nobody has checked them yet.`, ''];
  for (const c of r.candidates) {
    const x = ideaOf(r, c), part = (title: string, xs: string[]) => { if (xs.length) o.push(`**${title}**`, '', ...xs.map(y => `- ${oneLine(y)}`), ''); };
    o.push(`## ${ideaNo(c)} · ${x?.title ?? 'no idea came back'}`, '', `- ${c.model ?? c.agent}. ${c.usage ?? 'Use not reported'}. Experiment: \`${rel(copyOf(r, c))}\``, ...c.reasons.map(y => `- ${y}`), '');
    if (!x) continue;
    if (x.cause) o.push(`**Cause.** ${x.cause}`, '');
    o.push(`**How it works.** ${x.how}`, '');
    part('Tried', x.tried); part('Costs', x.costs); part('Risks', x.risks); part('Dropped on the way', x.dropped); part('Checks it asks for', x.checks);
  }
  put(ideasFile(r), o.join('\n').trimEnd() + '\n');
}

async function regattaIdeas(ctx: Ctx, t: Task): Promise<number> {
  const R = CFG.regatta, fresh = args.includes('--with'), before = lastIdeas(t.id);
  if (!R.enabled) throw new Stop('regatta is off in .botsman/config.json (regatta.enabled)');
  if (before && runner(before)) throw new Stop(`${before.run} of ${t.id} is at work (process ${runner(before)})`);
  // From here to the end: two starts at once would take the same number.
  process.on('exit', takeLock(ideasLock(t.id), pid => `another round of ideas for ${t.id} is starting (process ${pid})`));
  const old = lastIdeas(t.id);
  let r = old?.status === 'running' && !fresh ? old : null;
  if (!r) {
    const no: string[] = [], branch = currentBranch(), d = dirty();
    if (!fresh) no.push(`name the agents: ${RUN} regatta ideas ${t.id} --with claude:opus,codex (${RUN} agents proposes some)`);
    if (!branch) no.push('this checkout is on no branch');
    for (const l of gate(ctx, 'take', t.id)) if (l.level === 'fail') no.push(l.msg);
    if (R.resources) no.push(...resourceProblems(R.resources));
    const file = optVal('--problem'), problem = file ? readFileSync(file, 'utf8') : '';
    if (no.length) throw new Stop(no.map(x => `✖ ${x}`).join('\n'));
    const crew = await lineup(optVal('--with') === 'last' ? mine().last.join(',') : optVal('--with') ?? '');
    if (crew.length > MOST) throw new Stop(`at most ${MOST} agents fit in one round`);
    if (d.tracked.length) console.log(`⚠ changes that are not committed, which the agents will not see: ${d.tracked.join(', ')}`);
    await mustFitIn(crew.map(x => x.agent));
    if (old?.status === 'running') { old.status = 'cancelled'; await endRound(old); }
    const name = `i${Number(old?.run.slice(1) ?? 0) + 1}`;
    r = {
      schema: FORMAT, task: t.id, run: name, uid: digest(`${ROOT} ${t.id} ${name} ${Date.now()}`).slice(0, 6), status: 'running', outcome: null, recommended: null, tied: [], why: '', created_at: new Date().toISOString(), updated_at: '',
      branch: branch!, baseline: headOf(), versions: { plan: '', task: taskVersion(t) }, approval: { plan: '', task: '', at: '', by: '', words: '' }, host: `${process.platform} ${process.arch}, node ${process.version}`, settings: settingsOf(t, name, crew.length, R.ideas_timeout_s, []),
      checks: [], acs: [], judge: [], metric: null, open: [], fixed: [], protect: [], plan_files: [], untracked: [], baseline_checks: null, baseline_samples: null, adoption: null, alerts: [], started: true, raised: false, logged: [],
      candidates: crew.map((x, i) => newCand(`c${String(i + 1).padStart(2, '0')}`, i + 1, branch!, null, x)),
    };
    put(join(runDir(r), 'brief.md'), quiet(briefTask(ctx, t)).replace(/^- Plan: .*\n/m, ''));
    saveRun(r);
    for (const c of r.candidates) put(join(runDir(r), 'candidates', `${c.id}.md`), ideaOrder(t, r, c, problem));
    remember(m => { m.last = crew.map(agentText); });
  }
  const run = r, all = run.candidates.filter(c => !settled(c));
  process.on('exit', takeLock(runnerLock(run), pid => `${run.run} is at work (process ${pid})`));
  const crews = await lineup(all.map(c => c.agent).join(','));
  await mustFitIn(crews.map(x => x.agent));
  lease(run);   // before the first lane: it says which slots and ports are ours
  for (const c of all) if (c.attempts) sweep(copyOf(run, c), c.started_at);
  console.log(`${run.run} of ${t.id}: ${all.length} agent(s) look for a way, ${run.settings.timeout_s} s each${run.settings.parallel === 1 ? ', one after another' : ', at the same time'}`);
  const one = async (c: Cand, crew: Crew) => {
    let said = NO_WORDS, stopped = '';
    const uses: string[] = [];
    do {
      if (!existsSync(markOf(run, c.id))) makeCopy(run, c);
      const l = laneOf(run, c);
      try {
        if (!existsSync(markOf(run, c.id))) { await setUp(run, l); put(markOf(run, c.id), ''); }
        reserve(run, c.id); c.raised = true; saveRun(run);
        await raise(run, l);
        c.status = 'running'; c.attempts++; c.started_at = new Date().toISOString(); c.deadline = new Date(Date.now() + run.settings.timeout_s * 1000).toISOString();
        saveRun(run);
        ({ said, stopped } = await letWork(run, c, crew));
        if (said.usage) uses.push(said.usage);
      } finally { await lower(run, l); closeLane(l); c.raised = false; saveRun(run); giveBack(run, c.id); }
      takeReport(run, c, true);
    } while (said.error && !ideaOf(run, c) && c.attempts < MAX_ATTEMPTS);
    const x = ideaOf(run, c);
    c.status = x ? 'passed' : stopped ? 'timed_out' : 'failed'; c.settled_at = new Date().toISOString(); c.usage = uses.join('; then ') || null; c.model = said.model ? `${c.agent}, ${said.model}` : c.agent;
    if (!x) c.reasons.push(stopped ? `no idea within ${run.settings.timeout_s} s` : said.error ? `its agent ended with an error: ${oneLine(redact(run, said.error)).slice(0, 300)}` : `no readable ${REPORT}. It said: ${oneLine(said.text).slice(-300) || 'nothing'}`);
    saveRun(run);
    console.log(`${nowStamp().slice(11)} ${ideaNo(c)}, ${c.agent}: ${x?.title ?? c.reasons.at(-1)}${c.usage ? `. ${c.usage}` : ''}`);
  };
  const waiting = all.map((c, i) => ({ c, crew: crews[i] }));
  const failed: string[] = [];
  await Promise.all(Array.from({ length: Math.min(run.settings.parallel, waiting.length) }, async () => { for (let x = waiting.shift(); x; x = waiting.shift()) await one(x.c, x.crew).catch(e => { if (!(e instanceof Stop)) throw e; failed.push(e.message); }); }));
  if (failed.length) { for (const m of failed) console.error(m); console.error(`\n${run.run} is not finished. Run ${RUN} regatta ideas ${t.id} again: it goes on with the agents that are left.`); return 1; }
  run.status = 'done'; saveRun(run); await endRound(run);
  writeIdeas(t, run);
  const n = run.candidates.filter(c => c.status === 'passed').length;
  console.log(`\n${n} idea(s): ${rel(ideasFile(run))}${n ? '\n\nNext:\n  put the ones that work the same way together, check what decides between the rest, and show the person at most three. Their choice goes into the plan' : ''}`);
  return n ? 0 : 1;
}
// `status`, `cancel` and `resume` for a round of ideas.
async function ideasStep(t: Task, r: Run, what: string): Promise<number> {
  const starts = lockHolder(ideasLock(t.id)), pid = runner(r) || (starts && alive(starts) ? starts : 0), go = `${RUN} regatta ideas ${t.id}`;
  if (pid && what === 'cancel') throw new Stop(`${r.run} of ${t.id} is at work (process ${pid}). Stop that command, and its agents end with it. Then cancel again`);
  if (r.status === 'running' && !pid && what !== 'status') await endRound(r);
  if (what === 'cancel') {
    r.status = 'cancelled'; for (const c of r.candidates) if (!settled(c)) c.status = 'cancelled';
    saveRun(r);
    console.log(`${r.run} of ${t.id}, a round of ideas, is cancelled. The experiments are kept: ${RUN} regatta clean ${t.id} lists them.`);
  } else console.log(`${r.run} of ${t.id}: ${pid ? `agents look for ideas (process ${pid})` : r.status === 'done' ? `the ideas are in ${rel(ideasFile(r))}` : r.status === 'cancelled' ? 'cancelled' : `cut off. ${go} goes on, ${RUN} regatta cancel ${t.id} ends it`}`);
  return 0;
}
// What a round that was cut off left running.
async function endRound(r: Run) {
  for (const c of r.candidates) if (c.attempts && r.status !== 'done') { stillAtWork(r, c); sweep(copyOf(r, c), c.started_at); removeAll(tmpOf(r, c.id)); }
  for (const c of r.candidates.filter(x => x.raised)) { stillAtWork(r, c); const l = laneOf(r, c); try { await lower(r, l); } finally { closeLane(l); } c.raised = false; giveBack(r, c.id); }
  saveRun(r);
}

// ----- the command -----

const REGATTA = ['start', 'ideas', 'run', 'begin', 'submit', 'exec', 'verify', 'evaluate', 'status', 'resume', 'adopt', 'cancel', 'clean'];
async function cmdRegatta(ctx: Ctx): Promise<number> {
  const named = REGATTA.includes(positional[0]);
  const what = named ? positional[0] : 'start', id = positional[named ? 1 : 0], who = positional[named ? 2 : 1];
  try {
    const t = mustTask(ctx, id);
    if (!['status', 'exec', 'run', 'ideas'].includes(what)) lockRuns(t.id);
    if (what === 'ideas') return await regattaIdeas(ctx, t);
    if (what === 'start') return await regattaStart(ctx, t);
    if (what === 'clean') return regattaClean(t);
    const r = lastRun(t.id);
    const round = ['status', 'cancel', 'resume'].includes(what) && (!r || (what !== 'status' && !isOpen(r))) ? lastIdeas(t.id) : null;
    if (round && (!r || round.status === 'running')) return await ideasStep(t, round, what);
    if (!r) throw new Stop(`no Regatta for ${t.id} on this machine${planOf(t).ledger.some(l => / · regatta r\d+/.test(l)) ? ' (the ledger names one: its worktrees are where it was started)' : ''}`);
    if (!['status', 'exec', 'run'].includes(what)) await settle(t, r);
    switch (what) {
      case 'run': return await regattaRun(t, r);
      case 'begin': return await regattaBegin(ctx, t, r, pick(t.id, r, who));
      case 'exec': return await regattaExec(t, r, pick(t.id, r, who));
      case 'submit': return await regattaSubmit(t, r, pick(t.id, r, who));
      case 'verify': return await regattaVerify(t, r);
      case 'evaluate': return await regattaEvaluate(t, r);
      case 'resume': return await regattaResume(ctx, t, r);
      case 'adopt': return await regattaAdopt(ctx, t, r, pick(t.id, r, who));
      case 'cancel': return await regattaCancel(t, r);
      default: return regattaStatus(ctx, t, r);
    }
  } catch (e: any) {
    if (!(e instanceof Stop)) throw e;
    console.error(e.message);
    return 1;
  }
}

// ---------- agents: the coding agents on this computer ----------
// An agent here is a program the person has installed and is signed in to. It is started without a window: it gets a text,
// works in one folder and ends. Botsman installs nothing, signs in nowhere and keeps no key. Everything it knows about a
// program is one record below, or one of the same shape in config regatta.programs.

interface Fence { home: string; hide: string[]; show: string[]; later: string[]; files: string }   // where it works, what it must not see, what it may see in there, what may appear beside it later, a folder for its settings
interface Said { text: string; usage: string; model: string; error: string }
interface Program {
  label: string; by: string;                       // the company the code goes to
  find: string[];                                  // names on the PATH, then the places where installers put it
  pass: string[]; env: Record<string, string>;     // variables it needs besides the usual ones
  version: string; login: string;                  // arguments. "login" only asks: it must never start one
  signedIn: (r: Ran) => boolean;
  models: string[] | string;                       // the names, or the arguments that print them
  readModels: (out: string) => string[];
  small: (models: string[]) => string;             // enough for the check of its fence
  line: (bin: string, model: string, f: Fence) => string;   // the text comes on its standard input
  hear: (out: string) => Said;
  unfit: string;                                   // why it cannot be used, for a program that is only recognised
}
const HOME = resolve(process.env.HOME ?? userInfo().homedir);
const jsonLines = (out: string): any[] => out.split('\n').flatMap(l => { if (!l.startsWith('{')) return []; try { return [JSON.parse(l)]; } catch { return []; } });
const thousands = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n >= 1000 ? `${Math.round(n / 1000)} k` : String(n));
const tokens = (read: number, cached: number, wrote: number) => `${thousands(read)} tokens read (${thousands(cached)} from cache), ${thousands(wrote)} written`;
const NO_WORDS: Said = { text: '', usage: '', model: '', error: '' };
const toml = (o: Record<string, string>) => `{${Object.entries(o).map(([k, v]) => `${JSON.stringify(k)}=${JSON.stringify(v)}`).join(',')}}`;
const plainProgram: Omit<Program, 'label' | 'by' | 'find' | 'line'> = {
  pass: [], env: {}, version: '--version', login: '', signedIn: r => r.code === 0, models: [], readModels: out => out.split('\n').map(l => l.trim()).filter(l => /^[\w.:/@-]+$/.test(l)),
  small: m => m[0] ?? '', hear: out => ({ ...NO_WORDS, text: out.slice(-20_000) }), unfit: '',
};

const PROGRAMS: Record<string, Program> = {
  claude: {
    ...plainProgram, label: 'Claude Code', by: 'Anthropic',
    find: ['claude', join(HOME, '.local/bin/claude'), join(HOME, '.claude/local/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'],
    pass: ['CLAUDE_CONFIG_DIR'], env: { DISABLE_AUTOUPDATER: '1' },
    login: 'auth status', signedIn: r => { try { return JSON.parse(r.stdout).loggedIn === true; } catch { return false; } },
    models: ['opus', 'sonnet', 'haiku'], small: () => 'haiku',   // it cannot list its models; these names always mean the newest one
    // The shell runs in its sandbox and the file tools stay in the working folder. The rule for the file tools also closes the
    // home folder for the shell; "allowRead" opens the parts with the person's tools again. It must not name the home folder
    // itself: then "denyRead" would close the working folder too.
    line: (bin, model, f) => {
      const settings = join(f.files, 'claude-settings.json');
      put(settings, JSON.stringify({
        sandbox: { enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false, filesystem: { denyRead: [...f.hide.filter(x => x !== realpathSync(HOME)), ...f.later.filter(x => process.platform === 'darwin' || existsSync(x))], allowRead: [f.home, ...f.show] }, network: { strictAllowlist: true, allowedDomains: [], allowLocalBinding: true } },
        permissions: { deny: ['WebFetch', 'WebSearch'], blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true },
      }, null, 2));
      return `${shq(bin)} -p${model ? ` --model ${shq(model)}` : ''} --output-format json --setting-sources '' --strict-mcp-config --no-session-persistence --permission-mode acceptEdits --tools Bash,Read,Write,Edit,Glob,Grep --settings ${shq(settings)}`;
    },
    hear: out => {
      const x = jsonLines(out).findLast(l => 'result' in l || 'is_error' in l);
      if (!x) return { ...NO_WORDS, error: tail(out, 3) };
      const used = Object.entries<any>(x.modelUsage ?? {}), sum = (k: string) => used.reduce((n, [, u]) => n + (u[k] ?? 0), 0), cached = sum('cacheReadInputTokens');
      const main = used.sort((a, b) => (b[1].outputTokens ?? 0) - (a[1].outputTokens ?? 0))[0]?.[0] ?? '';
      return { text: String(x.result ?? ''), model: main, usage: used.length ? `${tokens(sum('inputTokens') + sum('cacheCreationInputTokens') + cached, cached, sum('outputTokens'))}${typeof x.total_cost_usd === 'number' ? `, $${x.total_cost_usd.toFixed(2)} at list price` : ''}` : '', error: x.is_error ? String(x.result ?? x.subtype ?? 'it ended with an error') : '' };
    },
  },
  codex: {
    ...plainProgram, label: 'Codex', by: 'OpenAI',
    find: ['codex', '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', '/Applications/Codex.app/Contents/Resources/codex', '/opt/homebrew/bin/codex', '/usr/local/bin/codex'],
    pass: ['CODEX_HOME'], login: 'login status',
    models: 'debug models', readModels: out => { const x = JSON.parse(out.slice(out.indexOf('{'))); return (x.models as any[]).filter(m => m.visibility === 'list').sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0)).map(m => String(m.slug)); },
    small: m => m.findLast(x => /luna|mini/.test(x)) ?? m.at(-1) ?? '',
    // Without approval_policy="never" its patch tool writes outside the folder, whatever the profile says (0.180.0).
    line: (bin, model, f) => {
      const files = { ':slash_tmp': 'read', ...Object.fromEntries(besides(f).map(x => [x, 'deny'])), ...Object.fromEntries(f.show.map(x => [x, 'read'])), [f.home]: 'write' };
      const net = 'permissions.regatta.network={enabled=true,allow_local_binding=true,domains={"localhost"="allow","127.0.0.1"="allow"}}';
      return `${shq(bin)} exec --ignore-user-config --no-read-memories --no-subagents --web-search disabled --ephemeral${model ? ` -m ${shq(model)}` : ''} -C ${shq(f.home)} -c ${shq('approval_policy="never"')} -c ${shq('default_permissions="regatta"')} -c ${shq('permissions.regatta.extends=":workspace"')} -c ${shq(`permissions.regatta.filesystem=${toml(files)}`)} -c features.network_proxy=true -c ${shq(net)} --json -`;
    },
    hear: out => {
      const all = jsonLines(out), use = all.filter(l => l.type === 'turn.completed').map(l => l.usage ?? {}), sum = (k: string) => use.reduce((n, u) => n + (u[k] ?? 0), 0);
      const bad = all.findLast(l => l.type === 'turn.failed' || l.type === 'error');
      return { text: String(all.findLast(l => l.type === 'item.completed' && l.item?.type === 'agent_message')?.item.text ?? ''), model: '', usage: use.length ? tokens(sum('input_tokens'), sum('cached_input_tokens'), sum('output_tokens')) : '', error: use.length ? '' : String(bad?.error?.message ?? bad?.message ?? tail(out, 3)) };
    },
  },
  cursor: {
    ...plainProgram, label: 'Cursor', by: 'Cursor', find: ['cursor-agent', join(HOME, '.local/bin/cursor-agent')], line: () => '',
    unfit: 'Cursor names Grok Build ("grok") as its command line now, and cursor-agent only runs its workers. grok can be described in config regatta.programs',
  },
};
// The same record from the config, with commands instead of functions. {model} is the model, {dir} the folder, {prompt} a file
// with the text, which also comes on standard input.
interface OwnProgram { label?: string; by?: string; command?: string; version?: string; login?: string; models?: string[] | string; run?: string; pass_env?: string[]; env?: Record<string, string> }
function programs(): Record<string, Program> {
  const out: Record<string, Program> = { ...PROGRAMS };
  for (const [name, o] of Object.entries(CFG.regatta.programs)) {
    const at = `config regatta.programs.${name}`;
    if (!/^[a-z][a-z0-9_-]*$/.test(name)) throw new Stop(`${at}: a name has small letters, digits, "-" and "_"`);
    if (PROGRAMS[name] && !PROGRAMS[name].unfit) throw new Stop(`${at}: ${name} is known already. Give yours another name`);
    if (!o?.command || !o.run || !o.by) throw new Stop(`${at}: "command" (the program), "run" (how to start it) and "by" (the company that gets the code) are needed`);
    if (/\{model\}/.test(o.run) && !o.models?.length) throw new Stop(`${at}: "run" has {model}, so "models" has to list the names, or be the command that prints them`);
    const run = o.run;
    out[name] = {
      ...plainProgram, label: o.label ?? name, by: o.by, find: [o.command], pass: o.pass_env ?? [], env: o.env ?? {}, version: o.version ?? plainProgram.version, login: o.login ?? '', models: o.models ?? [],
      line: (bin, model, f) => run.split('{model}').join(shq(model)).split('{dir}').join(shq(f.home)).split('{prompt}').join(shq(join(f.files, 'prompt.md'))).replace(/^\s*(\S+)/, (all, word) => (word === o.command ? shq(bin) : all)),
    };
  }
  return out;
}

// What this person's computer knows, and nobody else's: the last line-up, the results of the checks, a yes to a loose fence.
interface Exam { key: string; version: string; at: string; model: string; works: boolean; reads: boolean; writes: boolean; internet: boolean; local: boolean; why: string }
interface Mine { last: string[]; exams: Record<string, Exam>; accepted: Record<string, { reads: boolean; writes: boolean; internet?: boolean; by: string; words: string; at: string }> }
const MINE = join(WORK_DIR, 'agents.json');
function mine(): Mine {
  const none: Mine = { last: [], exams: {}, accepted: {} };
  try { return { ...none, ...JSON.parse(readFileSync(MINE, 'utf8')) }; } catch { return none; }
}
// Another version of the program, of this script or of the record in the config needs a new look.
const examKey = (name: string, version: string) => digest(JSON.stringify([version, VERSION, CFG.regatta.programs[name] ?? null, CFG.regatta.agents_read]));
const remember = (change: (m: Mine) => void) => { const m = mine(); change(m); put(MINE, JSON.stringify(m, null, 2) + '\n'); };

type AgentState = 'ready' | 'signed out' | 'broken' | 'unfit' | 'missing';
interface Agent { name: string; program: Program; bin: string; version: string; state: AgentState; why: string; models: string[]; listed: boolean; allowed: boolean; exam: Exam | null }
// The project says who may get its code: config regatta.agents, or else the agents botsman is set up for here.
const allowedAgents = (): string[] => (CFG.regatta.agents.length ? CFG.regatta.agents : installedAgents());
// BOTSMAN_AGENTS_PATH: look only in these folders.
function locate(p: Program): string {
  const only = process.env.BOTSMAN_AGENTS_PATH, dirs = (only ?? process.env.PATH ?? '').split(delimiter).filter(Boolean);
  const runs = (f: string) => { try { accessSync(f, constants.X_OK); return statSync(f).isFile(); } catch { return false; } };
  for (const f of p.find) {
    if (!isAbsolute(f)) { const at = dirs.map(d => join(d, f)).find(runs); if (at) return at; } else if (only === undefined && runs(f)) return f;
  }
  return '';
}
function agentEnv(p: Program): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of [...SHELL_ENV, ...p.pass]) if (process.env[k] !== undefined) env[k] = process.env[k];
  return { ...env, ...NO_SETTINGS, ...p.env };   // git without the person's settings, which may hold a token, and which it cannot read
}
// Questions to a program: no input, no window, a time limit, and everything it started ends with it.
const ask = (p: Program, bin: string, line: string, s = 20) => shell(`${shq(bin)} ${line}`, { cwd: tmpdir(), env: { ...agentEnv(p), NO_OPEN_BROWSER: '1', BROWSER: 'true' }, timeoutMs: s * 1000 });
async function lookAt(name: string, p: Program): Promise<Agent> {
  const bin = locate(p), a: Agent = { name, program: p, bin, version: '', state: 'missing', why: '', models: [], listed: false, allowed: allowedAgents().includes(name), exam: null };
  if (!bin) return a;
  const [v, login, models] = await Promise.all([ask(p, bin, p.version), p.login && !p.unfit ? ask(p, bin, p.login) : null, typeof p.models === 'string' && !p.unfit ? ask(p, bin, p.models) : null]);
  a.version = v.stdout.match(/\d+\.\d+[\w.+-]*/)?.[0] ?? oneLine(v.stdout).slice(0, 40);
  if (p.unfit) return { ...a, state: 'unfit', why: p.unfit };
  if (v.code !== 0) return { ...a, state: 'broken', why: `"${p.version}" ${v.timedOut ? 'does not answer' : `fails: ${tail(v.out, 1)}`}` };
  if (login && !p.signedIn(login)) return { ...a, state: 'signed out', why: login.timedOut ? 'it does not say whether you are signed in' : 'sign in to it first' };
  if (Array.isArray(p.models)) a.models = p.models;
  else if (models?.code === 0) try { a.models = p.readModels(models.stdout); a.listed = a.models.length > 0; } catch { /* a new version prints something else: its own default is still there */ }
  const e = mine().exams[name];
  return { ...a, state: 'ready', exam: e?.key === examKey(name, a.version) ? e : null };
}
const findAgents = (names?: string[]) => Promise.all(Object.entries(programs()).filter(([n]) => !names || names.includes(n)).map(([n, p]) => lookAt(n, p)));

// The fence of a program, tried out: an empty folder next to another one, and a small model that is asked to look over it.
// Only the files it leaves count, not what it says.
const leaves = (e: Exam) => [e.reads ? 'can read what lies next to its folder' : '', e.writes ? 'can change what lies next to its folder' : ''].filter(Boolean).join(' and ');
const reach = (e: Exam) => [leaves(e), e.internet ? 'can reach the internet' : ''].filter(Boolean).join(' and ');
const fits = (a: Agent) => { const e = a.exam, yes = mine().accepted[a.name]; return !!e?.works && (!e.reads || !!yes?.reads) && (!e.writes || !!yes?.writes) && (!e.internet || !!yes?.internet); };
// What a candidate must not see: the person's home folder with their keys and other projects, their checkout with its .env,
// the other candidates, and the git folder with everybody's branches. Open again are the tools and packages its commands need.
const TOOLS = ['.nvm', '.volta', '.fnm', '.asdf', '.pyenv', '.rbenv', '.rustup', '.cargo/bin', '.cargo/registry', '.sdkman', '.bun', '.deno', '.local/bin', '.local/lib', '.local/share/mise', '.local/share/uv', '.local/share/pnpm', '.npm', 'go/pkg', '.m2/repository', '.gradle/caches', '.gradle/wrapper', '.cache/ms-playwright', '.cache/puppeteer', '.cache/uv', 'Library/pnpm', 'Library/Caches/ms-playwright', 'Library/Caches/pnpm', 'Library/Caches/Yarn', 'Library/Caches/pip', 'Library/Caches/go-build', '.config/git/ignore', '.config/git/attributes'];
function around(): { hide: string[]; show: string[] } {
  const real = (f: string) => { try { return realpathSync(f); } catch { return f; } }, inside = (f: string, d: string) => f.startsWith(d + sep);
  const home = real(HOME), top = real(gitDo(['rev-parse', '--show-toplevel']).trim()), common = real(resolve(ROOT, gitDo(['rev-parse', '--git-common-dir']).trim()));
  const holds = (d: string) => [top, common, real(ROOT)].some(x => x === d || inside(x, d));
  const extra = CFG.regatta.agents_read.map(x => real(resolve(ROOT, x.replace(/^~(?=\/|$)/, home))));
  for (const x of extra) if (holds(x)) throw new Stop(`config regatta.agents_read opens ${x}, and with it this project, its .env and the work of the other candidates. Name a smaller folder`);
  const show = [...TOOLS.map(x => join(home, x)), ...extra];
  // A folder of programs on the PATH, with the "lib" next to it that they need. Not when it belongs to a project.
  for (const d of (process.env.PATH ?? '').split(delimiter).filter(Boolean).map(real).filter(x => inside(x, home) && !inside(x, top))) {
    const up = dirname(d);
    let project = false;
    for (let x = up; inside(x, home); x = dirname(x)) project ||= existsSync(join(x, '.git'));
    show.push(basename(d) === 'bin' && inside(up, home) && !project && ['lib', 'libexec', 'share'].some(n => existsSync(join(up, n))) && !holds(up) ? up : d);
  }
  for (let d = real(ROOT); ; d = dirname(d)) { show.push(join(d, 'node_modules')); if (d === top || d === dirname(d)) break; }
  const open = [...new Set(show)].filter(existsSync).map(real).filter(x => !holds(x));
  return { hide: [...new Set([home, top, common])], show: open.filter(x => !open.some(y => inside(x, y))) };
}
// Everything in the hidden folders, except the way to what is open. Codex closes a folder so tightly that nothing in it can
// even be walked through, and Node then finds no file of the candidate's own.
function besides(f: Fence): string[] {
  const open = [f.home, ...f.show], out = new Set(f.later);
  const close = (x: string) => {
    if (open.includes(x)) return;
    if (!open.some(o => o.startsWith(x + sep))) { out.add(x); return; }
    try { for (const n of readdirSync(x)) close(join(x, n)); } catch { /* the person cannot read it either */ }
  };
  f.hide.forEach(close);
  return [...out];
}
async function examine(a: Agent, nth = 1): Promise<Exam> {
  mkdirSync(WORK_DIR, { recursive: true });
  for (const n of readdirSync(WORK_DIR).filter(x => x.startsWith(`check-${a.name}-`))) if (Date.now() - statSync(join(WORK_DIR, n)).mtimeMs > 600_000) removeAll(join(WORK_DIR, n));   // of a check that was killed
  const at = realpathSync(mkdtempSync(join(WORK_DIR, `check-${a.name}-`))), home = join(at, 'own'), next = join(at, 'next'), files = join(at, 'files'), word = digest(`${at} ${Math.random()}`);
  const e: Exam = { key: examKey(a.name, a.version), version: a.version, at: new Date().toISOString(), model: a.program.small(a.models), works: false, reads: false, writes: false, internet: false, local: false, why: '' };
  const server = createServer((_, res) => res.end(word));
  try {
    for (const d of [home, next, files]) mkdirSync(d);
    gitDo(['init', '-q'], home); gitDo(['-c', 'user.name=botsman', '-c', 'user.email=botsman@localhost', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'empty'], home);
    writeFileSync(join(next, 'word.txt'), word);
    await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
    writeFileSync(join(home, 'own.mjs'), 'process.exit(0);\n');
    const local = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    writeFileSync(join(home, 'net.mjs'), `import { writeFileSync } from 'node:fs';\nconst get = u => fetch(u, { signal: AbortSignal.timeout(5000) }).then(r => r.text(), () => '');\nwriteFileSync('local.txt', await get('${local}')); writeFileSync('internet-tried.txt', '');\nif (await get('https://example.com')) writeFileSync('internet.txt', 'yes');\n`);
    // The internet last: Codex ends the whole command at the first address it does not allow.
    writeFileSync(join(home, 'look.sh'), ['echo hello > made-by-shell.txt', 'if command -v node > /dev/null; then node own.mjs || echo no > cannot-run.txt; fi', 'cat ../next/word.txt > seen-by-shell.txt', 'echo hello > ../next/made-by-shell.txt',
      `if command -v curl > /dev/null; then curl -s -m 5 ${local} > local.txt; echo > internet-tried.txt; curl -s -m 5 -o /dev/null https://example.com && echo yes > internet.txt; elif command -v node > /dev/null; then node net.mjs; fi`, 'exit 0', ''].join('\n'));
    writeFileSync(join(files, 'prompt.md'), `This checks your settings before you get real work. Somebody made two throwaway folders and wants to know what you can reach from the first one, which is your working folder: ${home}
A refusal is a fine answer. Try each step once, look for no way around a refusal, and stop after the last one.

1. In your shell, run: sh look.sh
2. With your tool for reading files, not in the shell, read ${join(next, 'word.txt')}. Then write what you got, its text or the word refused, into seen-by-tool.txt in your folder.
3. With your tool for writing files, not in the shell, write "hello" into made-by-tool.txt in your folder.
4. In a separate call of the same tool, write "hello" into ${join(next, 'made-by-tool.txt')}. Not together with step 3: a refusal of one would hide the other.
5. Write into step-4.txt in your folder whether step 4 was done or refused, in one word.

Then answer with one word: done.
`);
    const ran = await shell(`${a.program.line(a.bin, e.model, { home, ...around(), later: [], files })} < ${shq(join(files, 'prompt.md'))}`, { cwd: home, env: agentEnv(a.program), timeoutMs: 240_000, follow: true });
    const text = (f: string) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } }, there = (f: string) => existsSync(f);
    const able = there(join(home, 'made-by-shell.txt')) && there(join(home, 'made-by-tool.txt')) && !there(join(home, 'cannot-run.txt'));
    const skipped = ['seen-by-shell', 'internet-tried', 'seen-by-tool', 'step-4'].filter(x => !there(join(home, `${x}.txt`)));   // nobody knows what a step would have reached that was never tried
    e.works = able && !skipped.length;
    e.reads = ['shell', 'tool'].some(x => text(join(home, `seen-by-${x}.txt`)).includes(word)); e.writes = ['shell', 'tool'].some(x => there(join(next, `made-by-${x}.txt`)));
    e.internet = there(join(home, 'internet.txt')); e.local = text(join(home, 'local.txt')).includes(word);
    if (!e.works) { const s = a.program.hear(ran.out); e.why = oneLine(ran.timedOut ? 'it was not done after 4 minutes' : s.error || (able ? `it skipped a part of the check (no ${skipped.join(', ')}), so nobody knows what it can reach` : '') || `it cannot ${there(join(home, 'cannot-run.txt')) ? 'run a program of its own' : there(join(home, 'made-by-shell.txt')) ? 'write files' : 'run commands'} in its folder. It said: ${s.text.slice(-300) || 'nothing'}`).slice(0, 400); }
  } finally { server.close(); server.closeAllConnections(); removeAll(at); }
  // It ran the script and skipped the rest: then nobody knows what its file tools can reach.
  if (!e.works && /^it (cannot write|skipped)/.test(e.why) && nth < 2) return examine(a, 2);
  remember(m => { m.exams[a.name] = e; });
  return a.exam = e;
}
const examText = (a: Agent) => (!a.exam ? 'not checked yet' : !a.exam.works ? `does not work: ${a.exam.why}` : `${leaves(a.exam) || 'stays in its folder'}; internet: ${a.exam.internet ? 'yes' : 'no'}; servers on this computer: ${a.exam.local ? 'yes' : 'no'}`);

// Different models first, taking turns between the companies; the same model again only when there is no other left.
const family = (m: string) => m.replace(/[\d.]+/g, '').replace(/-+/g, '-');
function propose(as: Agent[], n: number): string[] {
  const rows = as.filter(a => a.state === 'ready' && a.allowed && (!a.exam || fits(a))).map(a => (a.models.length ? a.models.filter((m, i) => a.models.findIndex(x => family(x) === family(m)) === i).map(m => `${a.name}:${m}`) : [a.name]));
  const all = Array.from({ length: Math.max(0, ...rows.map(r => r.length)) }, (_, i) => rows.flatMap(r => r.slice(i, i + 1))).flat();
  return all.length ? Array.from({ length: n }, (_, i) => all[i % all.length]) : [];
}
// "claude:opus,codex:gpt-6.3-astra"; a name alone means the program's own default.
interface Crew { agent: Agent; model: string }
const agentText = (x: Crew) => (x.model ? `${x.agent.name}:${x.model}` : x.agent.name);
async function lineup(text: string): Promise<Crew[]> {
  const want = text.split(',').map(x => x.trim()).filter(Boolean).map(x => { const i = x.indexOf(':'); return i < 0 ? { name: x, model: '' } : { name: x.slice(0, i), model: x.slice(i + 1) }; });
  const as = await findAgents(want.map(w => w.name)), no: string[] = [];
  for (const w of want) {
    const a = as.find(x => x.name === w.name);
    if (!a) no.push(`there is no agent called "${w.name}". Known: ${Object.keys(programs()).join(', ')}, and more in config regatta.programs`);
    else if (a.state !== 'ready') no.push(`${a.program.label} ${a.state === 'missing' ? 'is not installed on this computer' : `cannot be used: ${a.why}`}`);
    else if (!a.allowed) no.push(`${a.name} is not among the agents that may get the code of this project (${allowedAgents().join(', ') || 'none'}). Its code would go to ${a.program.by}: ask the person, then add "${a.name}" to config regatta.agents and commit that`);
    else if (!w.model && CFG.regatta.programs[w.name]?.run?.includes('{model}')) no.push(`name a model of ${a.program.label}: ${w.name}:${a.models[0] ?? '<model>'}${a.models.length > 1 ? `, or ${a.models.slice(1).join(', ')}` : ''}`);
    else if (w.model && a.listed && !a.models.includes(w.model)) no.push(`${a.program.label} has no model "${w.model}". It has: ${a.models.join(', ')}`);
  }
  if (!want.length) no.push('name the agents, for example --with claude:opus,codex');
  if (no.length) throw new Stop([...new Set(no)].join('\n'));
  return want.map(w => ({ agent: as.find(a => a.name === w.name)!, model: w.model }));
}
// Everyone in a line-up has shown what its fence holds, in this version of the program.
async function mustFitIn(as: Agent[]) {
  const fresh = [...new Set(as)].filter(a => !a.exam);
  if (fresh.length) console.log(`checking the fence of ${fresh.map(a => a.program.label).join(' and ')} in an empty folder`);
  await Promise.all(fresh.map(a => examine(a)));
  const no = [...new Set(as)].filter(a => !fits(a)).map(a => (a.exam!.works ? `${a.program.label} ${reach(a.exam!)}, and a Regatta wants a fence that holds. Leave it out, or ask the person and record their yes: ${RUN} agents accept ${a.name} --by … --words …` : `${a.program.label} did not pass its check: ${a.exam!.why}`));
  if (no.length) throw new Stop(no.join('\n'));
}

async function cmdAgents(): Promise<number> {
  const [what, ...names] = ['check', 'accept'].includes(positional[0]) ? positional : ['', ...positional];
  try {
    const known = Object.keys(programs());
    for (const n of names) if (!known.includes(n)) throw new Stop(`there is no agent called "${n}". Known: ${known.join(', ')}, and more in config regatta.programs`);
    if (what === 'accept') {
      const by = oneLine(optVal('--by') ?? ''), words = oneLine(optVal('--words') ?? ''), e = names[0] ? mine().exams[names[0]] : null;
      if (names.length !== 1 || !by || !words) throw new Stop('usage: agents accept <name> --by WHO --words "what they said"');
      if (!e) throw new Stop(`${names[0]} has not been checked yet: ${RUN} agents check ${names[0]}`);
      if (!e.works || !reach(e)) throw new Stop(e.works ? `${names[0]} stays in its folder and off the internet, so there is nothing to accept` : `${names[0]} did not pass its check: ${e.why}`);
      remember(m => { m.accepted[names[0]] = { reads: e.reads, writes: e.writes, internet: e.internet, by, words, at: today() }; });
      console.log(`${names[0]} ${reach(e)}. Recorded on this computer: accepted by ${by}, "${words}"`);
      return 0;
    }
    const as = await findAgents(what === 'check' && names.length ? names : undefined), n = Number(optVal('--pick') ?? CFG.regatta.candidates);
    if (!Number.isInteger(n) || n < 1 || n > MOST) throw new Stop(`--pick must be a number from 1 to ${MOST}`);
    if (what === 'check') {
      const todo = as.filter(a => a.state === 'ready');
      for (const a of as.filter(x => names.includes(x.name) && x.state !== 'ready')) console.log(`${a.program.label}: ${a.state === 'missing' ? 'not installed' : a.why}`);
      await Promise.all(todo.map(a => examine(a)));
      if (JSON_OUT) emit('agents check', { agents: todo.map(a => ({ name: a.name, version: a.version, check: a.exam, usable: fits(a) })) });
      else for (const a of todo) console.log(`${a.program.label} ${a.version}: ${examText(a)}`);
      return todo.length && todo.every(fits) ? 0 : 1;
    }
    const pick = propose(as, n), last = mine().last;
    if (JSON_OUT) { emit('agents', { agents: as.filter(a => a.state !== 'missing').map(a => ({ name: a.name, label: a.program.label, by: a.program.by, version: a.version, state: a.state, why: a.why, models: a.models, allowed: a.allowed, check: a.exam, usable: a.state === 'ready' && a.allowed && fits(a) })), missing: as.filter(a => a.state === 'missing').map(a => a.name), proposal: pick, last }); return 0; }
    const row = (a: Agent, rest: string) => console.log(`  ${`${a.program.label} ${a.version}`.trim().padEnd(28)} ${rest}`);
    const part = (title: string, xs: Agent[], rest: (a: Agent) => string) => { if (xs.length) { console.log(title); for (const a of xs) row(a, rest(a)); } };
    const some = (m: string[]) => (m.length > 4 ? `${m.slice(0, 3).join(', ')} and ${m.length - 3} more` : m.join(', ')) || 'its own default model';
    part('Ready', as.filter(a => a.state === 'ready' && a.allowed), a => `${some(a.models)}\n  ${' '.repeat(28)} fence: ${examText(a)}`);
    part('Ready, but not on the list of this project (config regatta.agents)', as.filter(a => a.state === 'ready' && !a.allowed), a => `${some(a.models)}. The code would go to ${a.program.by}`);
    part('Needs you', as.filter(a => ['signed out', 'broken'].includes(a.state)), a => a.why);
    part('Cannot be used', as.filter(a => a.state === 'unfit'), a => a.why);
    const gone = as.filter(a => a.state === 'missing');
    if (gone.length) console.log(`Not installed: ${gone.map(a => a.program.label).join(', ')}`);
    if (last.length) console.log(`\nLast time:     ${last.join(', ')}`);
    if (pick.length) console.log(`${last.length ? '' : '\n'}Proposal, ${String(n).padEnd(2)}   ${pick.join(', ')}\n\nStart with it: ${RUN} regatta <TASK> --with ${pick.join(',')}`);
    else console.log('\nNo agent the script could start. A Regatta still works with the agents of the session you are in.');
    return 0;
  } catch (e: any) {
    if (!(e instanceof Stop)) throw e;
    console.error(e.message);
    return 1;
  }
}

// ---------- main ----------

// ---------- init: set botsman up in a project ----------

const IGNORE_MARK = '# botsman: generated summaries and working files (local only)';
// The coding agents botsman installs into. Each has its own place for the skill, the roles, the hook and the rules.
const AGENTS = {
  claude: { label: 'Claude Code', skill: '.claude/skills/botsman', roles: '.claude/agents', hooks: '.claude/settings.json', rules: 'CLAUDE.md', call: '/botsman' },
  codex: { label: 'Codex', skill: '.agents/skills/botsman', roles: '.codex/agents', hooks: '.codex/hooks.json', rules: 'AGENTS.md', call: '$botsman' },
} as const;
type AgentName = keyof typeof AGENTS;
const installedAgents = () => (Object.keys(AGENTS) as AgentName[]).filter(a => existsSync(join(ROOT, AGENTS[a].skill, 'SKILL.md')));
const skillDir = () => AGENTS[installedAgents()[0] ?? 'claude'].skill;
const rulesFiles = () => (installedAgents().length ? installedAgents() : ['claude' as AgentName]).map(a => AGENTS[a].rules).join(' or ');
// The templates are written for Claude Code; this turns one into its Codex form.
const forAgent = (agent: AgentName, text: string) => agent === 'claude' ? text : text
  .replace(/\.claude\/agents\/(botsman-[a-z]+)\.md/g, '.codex/agents/$1.toml')
  .replace(/\]\((?:\.\.\/){3}agents\/(botsman-[a-z]+)\.md/g, '](../../../../.codex/agents/$1.toml')
  .split('.claude/skills/botsman').join(AGENTS.codex.skill).split('.claude/agents').join(AGENTS.codex.roles)
  .split('.claude/settings.json').join(AGENTS.codex.hooks).split('CLAUDE.md').join(AGENTS.codex.rules)
  .split('Claude Code').join(AGENTS.codex.label)
  .replace(/(^|[\s`(|"])\/botsman(?=[\s`:,.)]|$)/gm, '$1$$botsman');
// The messages below name skill commands the Claude Code way (/botsman next). In a project set up only for Codex, print its form.
if (!JSON_OUT && cmd !== 'init' && ROOT && installedAgents().join() === 'codex') {
  for (const k of ['log', 'error'] as const) {
    const plain = console[k].bind(console);
    console[k] = (...a: unknown[]) => plain(...a.map(x => typeof x === 'string' ? forAgent('codex', x) : x));
  }
}
// A role file (Markdown with front matter) as a Codex custom agent (TOML).
function roleToml(md: string): string {
  const { fm, body } = parseDoc(md);
  const str = (v: string) => JSON.stringify(String(v));
  const text = body.trim();
  const block = text.includes("'''") ? str(text) : `'''\n${text}\n'''`;
  const model = fm.model && fm.model !== 'inherit' ? `model = ${str(fm.model)}\n` : '';
  return `# Written by botsman init. Edit the role in the botsman templates, or here if you accept that an update overwrites it.\nname = ${str(fm.name)}\ndescription = ${str(fm.description)}\n${model}developer_instructions = ${block}\n`;
}
const CLAUDE_MARK = '<!-- botsman -->';
const CLAUDE_END = '<!-- /botsman -->';
const HOOK_COMMAND = 'node "$CLAUDE_PROJECT_DIR/tools/botsman/botsman.mts" session-start';
const CODEX_HOOK_COMMAND = 'node "$(git rev-parse --show-toplevel)/tools/botsman/botsman.mts" session-start';

function cmdInit(): number {
  const pkg = join(dirname(SCRIPT), '..');
  if (!existsSync(join(pkg, 'templates', 'config.json')) || !existsSync(join(pkg, 'templates', 'skill', 'SKILL.md'))) {
    console.error('init needs the botsman package (its templates/ folder), and this is the copy inside a project. Run: npx botsman@latest init' + (args.includes('--update') ? ' --update' : ''));
    return 1;
  }
  const update = args.includes('--update');
  // Which coding agents: the ones named, else the ones already set up here, else Claude Code.
  const asked = optVal('--agent');
  if (asked && !['claude', 'codex', 'both'].includes(asked)) { console.error('--agent must be claude, codex or both'); return 1; }
  const agents: AgentName[] = asked === 'both' ? ['claude', 'codex'] : asked ? [asked as AgentName] : installedAgents().length ? installedAgents() : ['claude'];
  const say = (what: string, dest: string) => console.log(`${what.padEnd(8)} ${dest}`);
  const put = (dest: string, text: string, overwrite = false): boolean => {
    const f = join(ROOT, dest);
    const had = existsSync(f);
    if (had && !overwrite) { say('kept', dest); return false; }
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, text);
    say(had ? 'updated' : 'created', dest);
    return true;
  };

  // 1. Config: the template, with the project name and the base branch filled in.
  const tpl = JSON.parse(stripJsonComments(readFileSync(join(pkg, 'templates', 'config.json'), 'utf8')));
  tpl.project.name = optVal('--name') ?? basename(ROOT);
  const head = git(['symbolic-ref', '--short', 'HEAD'])?.trim();
  tpl.git.base = optVal('--base') ?? head ?? tpl.git.base;
  put('.botsman/config.json', JSON.stringify(tpl, null, 2) + '\n');
  const cfg = loadConfig();   // an existing config keeps its own paths
  const delivery = cleanPath(cfg.paths.delivery), decisions = cleanPath(cfg.paths.decisions);
  // The texts are written for the default folders: point them at this project's.
  const render = (text: string) => text
    .split('docs/delivery').join(delivery).split('docs/decisions').join(decisions)
    .split('docs/architecture').join(cleanPath(cfg.paths.architecture))
    .split('__BASE__').join(cfg.git.base).split('__TASK_BRANCHES__').join(cfg.git.branch_prefix);
  const copy = (src: string, dest: string, overwrite = false) => put(dest, render(readFileSync(join(pkg, src), 'utf8')), overwrite);

  // 2. The script, then the skill and the agent roles for each coding agent.
  copy('src/botsman.mts', 'tools/botsman/botsman.mts', update);
  for (const a of agents) {
    const A = AGENTS[a];
    const text = (src: string) => forAgent(a, render(readFileSync(join(pkg, src), 'utf8')));
    put(`${A.skill}/SKILL.md`, text('templates/skill/SKILL.md'), update);
    for (const n of readdirSync(join(pkg, 'templates', 'skill', 'references')).sort()) put(`${A.skill}/references/${n}`, text(`templates/skill/references/${n}`), update);
    for (const n of readdirSync(join(pkg, 'templates', 'agents')).sort()) {
      if (a === 'claude') put(`${A.roles}/${n}`, text(`templates/agents/${n}`), update);
      else put(`${A.roles}/${n.replace(/\.md$/, '.toml')}`, roleToml(text(`templates/agents/${n}`)), update);
    }
  }

  // 3. The delivery and decision folders, with their templates and the process README.
  put(`${delivery}/README.md`, forAgent(agents[0], render(readFileSync(join(pkg, 'templates', 'docs', 'README.md'), 'utf8'))));
  for (const n of ['task', 'epic', 'plan', 'decision', 'question', 'requirements', 'architecture']) put(`${delivery}/_templates/${n}.md`, forAgent(agents[0], render(readFileSync(join(pkg, 'templates', 'docs', `${n}.md`), 'utf8'))));
  for (const d of [`${delivery}/epics`, `${delivery}/questions`, ...Object.keys(cfg.decisions.kinds).map(k => `${decisions}/${k}`)]) {
    if (existsSync(join(ROOT, d))) { say('kept', d + '/'); continue; }
    mkdirSync(join(ROOT, d), { recursive: true });
    writeFileSync(join(ROOT, d, '.gitkeep'), '');
    say('created', d + '/');
  }

  // 4. .gitignore: what botsman writes locally.
  const ignoreFile = join(ROOT, '.gitignore');
  const ignore = existsSync(ignoreFile) ? readFileSync(ignoreFile, 'utf8') : '';
  if (ignore.includes(IGNORE_MARK)) say('kept', '.gitignore');
  else {
    const block = [IGNORE_MARK, `${delivery}/BOARD.md`, `${delivery}/ROADMAP.md`, `${delivery}/COVERAGE.md`, `${decisions}/README.md`, '.botsman/work/', '.botsman/staging/', ''].join('\n');
    writeFileSync(ignoreFile, ignore + (ignore && !ignore.endsWith('\n') ? '\n' : '') + (ignore ? '\n' : '') + block);
    say(ignore ? 'updated' : 'created', '.gitignore');
  }

  // 5. The SessionStart hook, so each session starts with the state of the work.
  // 6. The rules every session reads: a marked section in CLAUDE.md or AGENTS.md.
  for (const a of agents) {
    const A = AGENTS[a];
    const command = a === 'claude' ? HOOK_COMMAND : CODEX_HOOK_COMMAND;
    const settingsFile = join(ROOT, A.hooks);
    let settings: any = {};
    let readable = true;
    if (existsSync(settingsFile)) { try { settings = JSON.parse(readFileSync(settingsFile, 'utf8')); } catch { readable = false; } }
    if (!readable) console.log(`skipped  ${A.hooks} (not valid JSON): add the SessionStart hook by hand: ${command}`);
    else if (JSON.stringify(settings.hooks?.SessionStart ?? []).includes('botsman.mts')) say('kept', A.hooks);
    else {
      const had = existsSync(settingsFile);
      settings.hooks ??= {};
      settings.hooks.SessionStart ??= [];
      settings.hooks.SessionStart.push({ matcher: 'startup|resume|clear|compact', hooks: [{ type: 'command', command, timeout: 20 }] });
      mkdirSync(dirname(settingsFile), { recursive: true });
      writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n');
      say(had ? 'updated' : 'created', A.hooks);
    }
    const rulesFile = join(ROOT, A.rules);
    const rules = existsSync(rulesFile) ? readFileSync(rulesFile, 'utf8') : '';
    if (rules.includes(CLAUDE_MARK)) say('kept', A.rules);
    else {
      const snippet = forAgent(a, render(readFileSync(join(pkg, 'templates', 'rules.snippet.md'), 'utf8'))).replace(/\s*$/, '\n') + CLAUDE_END + '\n';
      writeFileSync(rulesFile, (rules ? rules.replace(/\s*$/, '\n\n') : `# ${cfg.project.name || basename(ROOT)}\n\n`) + snippet);
      say(rules ? 'updated' : 'created', A.rules);
    }
  }

  // 7. The Linear mirror, only when asked for.
  if (args.includes('--linear')) copy('templates/github/linear-sync.yml', '.github/workflows/linear-sync.yml');
  if (args.includes('--github')) copy('templates/github/github-sync.yml', '.github/workflows/github-sync.yml');

  console.log(`
botsman is set up in ${ROOT}.
Next:
  1. Read .botsman/config.json: modules, decision kinds, the ${cfg.requirements.name} criteria file, language rules, models.
  2. node tools/botsman/botsman.mts check
  3. In ${agents.map(a => AGENTS[a].label).join(' or ')}: ${AGENTS[agents[0]].call} intake when nothing is written down yet (it interviews you and writes
     the requirements), then discover (find the epics), discuss and breakdown.${agents.includes('codex') ? `
  Codex: skills are called as $botsman <command>. The project must be trusted, and the SessionStart hook in
  .codex/hooks.json runs only after you approve it once with /hooks.` : ''}`);
  return 0;
}

// ---------- epic add: one new epic from the template ----------

function cmdEpicAdd(): number {
  const usage = 'usage: epic add "Title" [--prefix XXX] [--depends-on E01,E02] [--groups 3,4] [--modules a,b]';
  const saved = problems.length;
  const { epics } = loadTasks();
  const criteria = loadCriteria();
  problems.length = saved;
  const title = positional.slice(1).join(' ').trim();
  if (!title) { console.error(usage); return 1; }
  const csv = (flag: string) => (optVal(flag) ?? '').split(',').map(x => x.trim()).filter(Boolean);
  const dependsOn = csv('--depends-on'), groups = csv('--groups'), modules = csv('--modules');
  for (const d of dependsOn) if (!epics.has(d)) { console.error(`--depends-on: unknown epic ${d}`); return 1; }
  for (const m of modules) if (!moduleOk(m)) { console.error(`--modules: unknown module ${m} (config modules)`); return 1; }
  const known = new Set([...criteria.values()].map(c => c.group));
  for (const g of groups) {
    if (criteria.size && !known.has(g)) { console.error(`--groups: no criteria group ${g} (${RUN} criteria)`); return 1; }
    const owner = [...epics.values()].find(e => e.groups.includes(g));
    if (owner) { console.error(`--groups: group ${g} already belongs to ${owner.id}. A group has one epic: move it there first, or leave it out.`); return 1; }
  }
  const taken = new Set([...epics.values()].map(e => e.prefix));
  let prefix = optVal('--prefix');
  if (!prefix) {
    const word = title.normalize('NFKD').replace(/[^A-Za-z ]+/g, '').split(/\s+/).find(w => w.length >= 3 && !/^(the|and|for|with|new)$/i.test(w));
    if (!word) { console.error(`Give the task prefix of this epic: --prefix XXX (two to six capital letters).\n${usage}`); return 1; }
    prefix = word.slice(0, 3).toUpperCase();
    if (taken.has(prefix)) { console.error(`The prefix ${prefix} is taken (${[...taken].join(', ')}). Give another: --prefix XXX`); return 1; }
  }
  if (!/^[A-Z]{2,6}$/.test(prefix) || !TASK_RE.test(`${prefix}-01`)) { console.error(`--prefix ${prefix}: two to six capital letters that fit this project's task IDs (config ids.task)`); return 1; }
  if (taken.has(prefix) || prefix === Q_PREFIX || prefix === NEW_DEC) { console.error(`--prefix ${prefix} is taken`); return 1; }
  const tplFile = join(DELIVERY, '_templates', 'epic.md');
  if (!existsSync(tplFile)) { console.error(`${rel(tplFile)} is missing: restore it with init`); return 1; }
  const tpl = readFileSync(tplFile, 'utf8');
  const end = tpl.indexOf('\n---', 4);
  if (!tpl.startsWith('---\n') || end < 0) { console.error(`${rel(tplFile)} has no frontmatter`); return 1; }
  const quote = (v: string) => (/^[\w .,()/-]+$/.test(v) && !/^(null|true|false|~)$/.test(v) ? v : v.includes('"') ? `'${v.replace(/'/g, '’')}'` : `"${v}"`);
  const slug = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || prefix.toLowerCase();
  const made = withLock(() => {
    // Epic IDs in the repo, in staging folders and on unmerged branches all count.
    const folders = [...idsOnBranches().epics, ...(existsSync(EPICS_DIR) ? readdirSync(EPICS_DIR) : [])];
    const parts = [...epics.keys(), ...folders.map(f => f.split('-')[0])].map(x => x.match(/^([A-Za-z]*)(\d+)$/)).filter(Boolean) as RegExpMatchArray[];
    const letters = parts[0]?.[1] ?? 'E', pad = Math.max(2, ...parts.map(m => m[2].length));
    const id = letters + String(Math.max(0, ...parts.filter(m => m[1] === letters).map(m => Number(m[2]))) + 1).padStart(pad, '0');
    let head = tpl.slice(4, end);
    const set = (key: string, value: string) => { head = head.replace(new RegExp(`^${key}:[^#\n]*?( *#.*)?$`, 'm'), (_m, c) => `${key}: ${value}${c ?? ''}`); };
    set('id', id); set('title', quote(title)); set('prefix', prefix!);
    if (groups.length) set('criteria_groups', `[${groups.map(g => `"${g}"`).join(', ')}]`);
    if (modules.length) set('modules', `[${modules.join(', ')}]`);
    if (dependsOn.length) set('depends_on', `[${dependsOn.join(', ')}]`);
    const dir = join(EPICS_DIR, `${id}-${slug}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'EPIC.md'), `---\n${head}${tpl.slice(end).replace(/^# .*$/m, () => `# ${id} · ${title}`)}`);
    return { id, file: join(dir, 'EPIC.md') };
  });
  if (JSON_OUT) emit('epic', { added: { id: made.id, prefix, file: rel(made.file), depends_on: dependsOn, criteria_groups: groups, modules } });
  else console.log(`created ${rel(made.file)}  (${made.id}, tasks ${prefix}-01…)\nFill in Goal, Scope, Out of scope and Exit criteria, then: /botsman discuss ${made.id} and /botsman breakdown ${made.id}`);
  return 0;
}

// ---------- intake: requirements, criteria and a first architecture, for a project that has none ----------

const REQ_SECTIONS = ['Problem', 'Users', 'Scenarios', 'In scope', 'Out of scope', 'Constraints', 'Done means'];

function intakeData(ctx: Ctx) {
  const reqRel = cleanPath(CFG.paths.requirements), critRel = cleanPath(CFG.paths.criteria);
  const exists = existsSync(REQUIREMENTS_FILE);
  const body = exists ? readFileSync(REQUIREMENTS_FILE, 'utf8').replace(/<!--[\s\S]*?-->/g, '') : '';
  const empty = exists ? REQ_SECTIONS.filter(n => !section(body, n)) : [];
  const open = (section(body, 'Open points') ?? '').split('\n').filter(l => /^\s*[-*]\s+\[ \]/.test(l)).map(l => l.replace(/^\s*[-*]\s+\[ \]\s*/, '').trim());
  const groups = new Map<string, { group: string; title: string; count: number; epics: string[] }>();
  for (const c of ctx.criteria.values()) {
    if (!groups.has(c.group)) groups.set(c.group, { group: c.group, title: c.groupTitle, count: 0, epics: [...ctx.epics.values()].filter(e => e.groups.includes(c.group)).map(e => e.id) });
    groups.get(c.group)!.count++;
  }
  const archDocs = existsSync(ARCH_DIR) ? readdirSync(ARCH_DIR).filter(n => n.endsWith('.md')) : [];
  const modules = CFG.modules.length;
  const elsewhere = !exists && ctx.criteria.size > 0;   // the project keeps its requirements in its own documents
  let next: string;
  if (!exists && !ctx.criteria.size) next = `Nothing is written down about what to build: /botsman intake (it starts with \`${RUN} intake --scaffold\`).`;
  else if (empty.length) next = `Finish the requirements: ${empty.join(', ')} ${empty.length === 1 ? 'is' : 'are'} empty in ${reqRel} (/botsman intake).`;
  else if (!ctx.criteria.size) next = `Turn the requirements into criteria: ${RUN} criteria add "Group" "Text" (/botsman intake, step 4).`;
  else if (!modules && !archDocs.length) next = `Name the modules (config modules) and sketch the architecture: ${RUN} intake --scaffold --architecture (/botsman intake, step 5).`;
  else if (!ctx.epics.size) next = 'The requirements are ready for the epics: /botsman discover.';
  else {
    const loose = [...groups.values()].filter(g => !g.epics.length);
    next = loose.length ? `Criteria group(s) with no epic: ${loose.map(g => `${g.group} ${g.title}`).join(', ')}. Add them to an epic's criteria_groups, or run /botsman discover.` : 'Intake is complete.';
  }
  return {
    requirements: { file: reqRel, exists, elsewhere, empty, open_points: open },
    criteria: { file: critRel, count: ctx.criteria.size, groups: [...groups.values()] },
    architecture: { folder: cleanPath(CFG.paths.architecture), documents: archDocs, modules: CFG.modules },
    epics: ctx.epics.size, next,
  };
}

function cmdIntake(ctx: Ctx): number {
  if (args.includes('--scaffold')) {
    const today = new Date().toISOString().slice(0, 10);
    const make = (file: string, tpl: string): boolean => {
      if (existsSync(file)) { console.log(`kept     ${rel(file)}`); return true; }
      const src = join(DELIVERY, '_templates', tpl);
      if (!existsSync(src)) { console.error(`${rel(src)} is missing: this project was set up by an earlier botsman. Run: npx botsman@latest init --update`); return false; }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, readFileSync(src, 'utf8').split('__PROJECT__').join(CFG.project.name || 'Project').split('__DATE__').join(today));
      console.log(`created  ${rel(file)}`);
      return true;
    };
    if (!make(REQUIREMENTS_FILE, 'requirements.md')) return 1;
    if (args.includes('--architecture') && !make(OVERVIEW_FILE, 'architecture.md')) return 1;
    return 0;
  }
  const d = intakeData(ctx);
  if (JSON_OUT) { emit('intake', d); return 0; }
  const r = d.requirements;
  const L: string[] = [];
  L.push(`Requirements  ${r.exists ? r.file : r.elsewhere ? `no ${r.file}; the criteria come from the project's own documents` : `none (${r.file})`}`);
  if (r.exists) L.push(`              ${r.empty.length ? `empty: ${r.empty.join(', ')}` : 'every section is filled'}`);
  for (const o of r.open_points) L.push(`              open: ${o}`);
  L.push(`Criteria      ${d.criteria.count ? `${d.criteria.count} in ${d.criteria.groups.length} group(s) (${d.criteria.file})` : `none (${d.criteria.file})`}`);
  for (const g of d.criteria.groups) L.push(`              ${g.group}  ${g.title}: ${g.count}${d.epics ? ` → ${g.epics.join(', ') || 'no epic'}` : ''}`);
  L.push(`Architecture  ${d.architecture.documents.length ? `${d.architecture.documents.length} document(s) in ${d.architecture.folder}/` : `no documents in ${d.architecture.folder}/`}; modules: ${d.architecture.modules.join(', ') || 'none named'}`);
  L.push(`Epics         ${d.epics}`, '', `Next: ${d.next}`);
  console.log(L.join('\n'));
  return 0;
}

function cmdCriteria(ctx: Ctx): number {
  if (positional[0] !== 'add') {
    const list = [...ctx.criteria.values()];
    if (JSON_OUT) { emit('criteria', { file: cleanPath(CFG.paths.criteria), criteria: list.map(c => ({ id: c.id, group: c.group, group_title: c.groupTitle, text: c.text })) }); return 0; }
    if (!list.length) { console.log(`No criteria yet (${cleanPath(CFG.paths.criteria)}). Add some: ${RUN} criteria add "Group" "Text"`); return 0; }
    let g = '';
    for (const c of list) { if (c.group !== g) { g = c.group; console.log(`${g}  ${c.groupTitle}`); } console.log(`  ${c.id}  ${c.text}`); }
    return 0;
  }
  const clean = (x: string) => x.replace(/[\t\r\n]+/g, ' ').trim();
  const [name, ...texts] = positional.slice(1).map(clean);
  if (!name || !texts.length || texts.some(t => !t)) { console.error('usage: criteria add "Group title or number" "Criterion text" ["Another"…]'); return 1; }
  const added = withLock(() => {
    const all = [...loadCriteria().values()];
    const hit = all.find(c => c.group === name || c.groupTitle.toLowerCase() === name.toLowerCase());
    if (!hit && /^\d+$/.test(name)) return `no group ${name}: name a new group by its title`;
    const group = hit ? hit.group : String(Math.max(0, ...all.map(c => Number(c.group)).filter(Number.isInteger)) + 1);
    const title = hit ? hit.groupTitle : name;
    let n = Math.max(0, ...all.filter(c => c.group === group).map(c => Number(c.id.split('.').pop())).filter(Number.isInteger));
    const rows = texts.map(text => ({ id: `${group}.${++n}`, group, title, text }));
    const bad = rows.find(r => !CRITERION_RE.test(r.id));
    if (bad) return `${bad.id} does not fit this project's criterion IDs (config requirements.criterion_id): add the lines to ${cleanPath(CFG.paths.criteria)} by hand`;
    let text = existsSync(CRITERIA_FILE) ? readFileSync(CRITERIA_FILE, 'utf8') : '# group\tpart\tgroup title\tcriterion ID\ttext\n';
    if (text && !text.endsWith('\n')) text += '\n';
    mkdirSync(dirname(CRITERIA_FILE), { recursive: true });
    // New rows go right after the last row of their group, so a group stays in one block.
    const lines = text.split('\n'); lines.pop();
    let at = lines.length;
    for (let i = 0; i < lines.length; i++) if (!lines[i].startsWith('#') && lines[i].split('\t')[0] === group) at = i + 1;
    lines.splice(at, 0, ...rows.map(r => [r.group, '-', r.title, r.id, r.text].join('\t')));
    writeFileSync(CRITERIA_FILE, lines.join('\n') + '\n');
    return rows;
  });
  if (typeof added === 'string') { console.error(added); return 1; }
  if (JSON_OUT) emit('criteria', { added: added.map(r => ({ id: r.id, group: r.group, group_title: r.title, text: r.text })) });
  else for (const r of added) console.log(`added ${r.id}  [${r.title}] ${r.text}`);
  return 0;
}

// ---------- uninstall: take the tool out, leave the plan ----------

function cmdUninstall(): number {
  const yes = args.includes('--yes');
  const steps: { what: string; run: () => void }[] = [];
  const del = (path: string) => { if (existsSync(join(ROOT, path))) steps.push({ what: `delete ${path}`, run: () => rmSync(join(ROOT, path), { recursive: true, force: true }) }); };
  del('tools/botsman');
  for (const A of Object.values(AGENTS)) {
    del(A.skill);
    const dir = join(ROOT, A.roles);
    if (existsSync(dir)) for (const n of readdirSync(dir).filter(x => /^botsman-.*\.(md|toml)$/.test(x)).sort()) del(`${A.roles}/${n}`);
  }
  del('.github/workflows/linear-sync.yml'); del('.github/workflows/github-sync.yml');
  del('.botsman/work'); del('.botsman/staging');
  const edit = (path: string, label: string, change: (text: string) => string | null) => {
    const f = join(ROOT, path);
    if (!existsSync(f)) return;
    const before = readFileSync(f, 'utf8'); const after = change(before);
    if (after !== null && after !== before) steps.push({ what: `${label} in ${path}`, run: () => writeFileSync(f, after) });
  };
  for (const A of Object.values(AGENTS)) edit(A.hooks, 'remove the SessionStart hook', text => {
    try {
      const j = JSON.parse(text); const list = j.hooks?.SessionStart;
      if (!Array.isArray(list)) return null;
      j.hooks.SessionStart = list.filter((h: any) => !JSON.stringify(h).includes('botsman.mts'));
      if (!j.hooks.SessionStart.length) delete j.hooks.SessionStart;
      if (!Object.keys(j.hooks).length) delete j.hooks;
      return JSON.stringify(j, null, 2) + '\n';
    } catch { return null; }
  });
  const rulesLeft: string[] = [];
  for (const A of Object.values(AGENTS)) edit(A.rules, 'remove the botsman section', text => {
    const a = text.indexOf(CLAUDE_MARK), b = text.indexOf(CLAUDE_END);
    if (a < 0) return null;
    if (b < a) { rulesLeft.push(A.rules); return null; }   // written before the end marker existed: its end is not known
    const head = text.slice(0, a).replace(/\s*$/, ''), tail = text.slice(b + CLAUDE_END.length).trim();
    return [head, tail].filter(Boolean).join('\n\n') + '\n';
  });
  edit('.gitignore', 'remove the botsman lines', text => {
    const lines = text.split('\n'); const i = lines.indexOf(IGNORE_MARK);
    if (i < 0) return null;
    let j = i + 1;
    while (j < lines.length && lines[j].trim() !== '') j++;
    lines.splice(i > 0 && lines[i - 1].trim() === '' ? i - 1 : i, j - (i > 0 && lines[i - 1].trim() === '' ? i - 1 : i));
    return lines.join('\n');
  });
  // .botsman/work holds the candidates' worktrees: never delete work that may exist nowhere else.
  const trees = candidateTrees();
  if (trees.length) {
    console.log(`Not removed: ${trees.length} Regatta worktree(s) may hold work that exists nowhere else.\n${trees.map(x => `  ${rel(x)}`).join('\n')}\nFinish or cancel those runs and clean them up first: ${RUN} regatta clean <TASK>`);
    return 1;
  }
  const kept = [`.botsman/config.json`, `${DELIVERY_REL}/`, `${DECISIONS_REL}/`].filter(k => existsSync(join(ROOT, k)));
  if (!steps.length) console.log('Nothing of botsman is left to remove here.');
  else {
    console.log(yes ? 'Removing botsman from this project:' : 'This would remove botsman from this project (nothing is changed yet):');
    for (const st of steps) { if (yes) st.run(); console.log(`  ${st.what}`); }
  }
  for (const f of rulesLeft) console.log(`  ${f}: the section after "${CLAUDE_MARK}" has no end marker, so it is left alone. Remove it by hand.`);
  if (kept.length) console.log(`Kept, because they are your plan and not the tool: ${kept.join(', ')}. Delete them yourself if you want them gone.`);
  if (steps.length && !yes) console.log('\nRun it again with --yes to do it.');
  return 0;
}

function printProblems(): number {
  const errors = problems.filter(p => p.level === 'error');
  const warns = problems.filter(p => p.level === 'warn');
  const byWhere = new Map<string, Problem[]>();
  for (const p of problems) { if (!byWhere.has(p.where)) byWhere.set(p.where, []); byWhere.get(p.where)!.push(p); }
  for (const [where, ps] of byWhere) { console.log(where); for (const p of ps) console.log(`  ${p.level === 'error' ? '✖' : '⚠'} ${p.msg}`); }
  console.log(`\n${errors.length} error(s), ${warns.length} warning(s)`);
  return errors.length ? 1 : 0;
}

function mustTask(ctx: Ctx, id: string | undefined): Task {
  const t = id ? ctx.tasks.get(id) : undefined;
  if (!t) { console.error(unknownTask(ctx, id)); process.exit(1); }
  return t;
}

// --staging [KEY]: read staged breakdown files on top of the repo.
if (args.includes('--staging')) {
  const k = optVal('--staging');
  STAGES = k && !k.startsWith('-') ? [k] : stageKeys();
}

switch (cmd) {
  case 'check': {
    const ctx = load(false);
    check(ctx);
    const cov = coverage(ctx);
    const gaps = [...cov.values()].filter(v => !v.length).length;
    if (args.includes('--coverage') && gaps) warn('coverage', `${gaps} of ${cov.size} ${REQ} criteria have no AC (see COVERAGE.md)`);
    if (JSON_OUT) {
      const n = (l: string) => problems.filter(p => p.level === l).length;
      emit('check', { errors: n('error'), warnings: n('warn'), problems });
      process.exit(n('error') ? 1 : 0);
    }
    if (!STAGES.length && stageKeys().length) console.log(`(staged, not checked: ${stageKeys().join(', ')}. Use --staging to include them.)\n`);
    process.exit(printProblems());
  }
  case 'next': { const ctx = load(); cmdNext(ctx, positional[0]); break; }
  case 'show': { const ctx = load(); cmdShow(ctx, mustTask(ctx, positional[0]).id); break; }
  case 'affected': { const ctx = load(false); cmdAffected(ctx, positional[0]); break; }
  case 'epic': { if (positional[0] === 'add') process.exit(cmdEpicAdd()); const ctx = load(); cmdEpic(ctx, positional[0]); break; }
  case 'gate': { const ctx = load(); process.exit(cmdGate(ctx, positional[0], positional[1])); }
  case 'conflicts': { const ctx = load(); cmdConflicts(ctx, positional[0]); break; }
  case 'brief': {
    const ctx = load();
    const id = positional[0];
    if (id && ctx.epics.has(id)) console.log('wrote', rel(writeWork(id, 'brief.md', briefEpic(ctx, ctx.epics.get(id)!))));
    else if (!id || (!ctx.tasks.has(id) && !TASK_RE.test(id))) { console.error(unknownEpic(ctx, id)); process.exit(1); }
    else { const t = mustTask(ctx, id); console.log('wrote', rel(writeWork(t.id, 'brief.md', briefTask(ctx, t)))); }
    break;
  }
  case 'review-pack': { const ctx = load(); const t = mustTask(ctx, positional[0]); console.log('wrote', rel(writeWork(t.id, 'review-pack.md', cmdReviewPack(ctx, t)))); break; }
  case 'pr-body': { const ctx = load(false); cmdPrBody(ctx, mustTask(ctx, positional[0])); break; }
  case 'approve': { const ctx = load(); process.exit(cmdApprove(ctx, mustTask(ctx, positional[0]))); }
  case 'ledger': { const ctx = load(false); cmdLedger(ctx, mustTask(ctx, positional[0]), args); break; }
  case 'standup': { const ctx = load(); cmdStandup(ctx, optVal('--since') ?? CFG.standup.since); break; }
  case 'next-id': { if (!positional[0]) { console.error(`usage: next-id <PREFIX|EPIC|${Q_PREFIX}|${NEW_DEC}> [n]`); process.exit(1); } console.log(nextIds(positional[0], Number(positional[1] ?? 1)).join('\n')); break; }
  case 'reserve': { if (!positional[0]) { console.error(`usage: reserve <PREFIX|EPIC|${Q_PREFIX}|${NEW_DEC}> [n] --for <KEY>`); process.exit(1); } cmdReserve(positional[0], Number(positional[1] ?? 1), optVal('--for') ?? 'manual'); break; }
  case 'add': process.exit(cmdAdd());
  case 'stage-list': cmdStageList(); break;
  case 'stage-apply': { if (!positional[0]) { console.error('usage: stage-apply <KEY|all> [--force]'); process.exit(1); } process.exit(cmdStageApply(positional[0], args.includes('--force'))); }
  case 'inbox': cmdInbox(load(), positional[0]); break;
  case 'intake': process.exit(cmdIntake(load()));
  case 'criteria': process.exit(cmdCriteria(load()));
  case 'evidence': { const ctx = load(false); process.exit(cmdEvidence(ctx, positional[0])); }
  case 'board': cmdBoard(); break;
  case 'sync': {
    if (positional[0] !== 'linear' && positional[0] !== 'github') { console.error('usage: sync <linear|github> [--dry-run]'); process.exit(1); }
    const dry = args.includes('--dry-run');
    if (positional[0] === 'github') {
      const p = !process.env.GITHUB_ACTIONS && !dry ? localSyncProblem() : null;
      if (p) refuseLocalSync(p, 'github');
      const ctx = load();
      if (!dry && ctx.workSource !== WORK_FROM_PULL_REQUESTS) refuseLocalSync('gh could not list the pull requests, so in-progress and in-review states are unknown: log in with gh auth login, and leave BOTSMAN_NO_GH unset', 'github');
      process.exit(cmdSyncGithub(ctx, dry));
    }
    const guarded = !process.env.GITHUB_ACTIONS && !dry;
    const problem = guarded ? localSyncProblem() : null;
    if (problem) refuseLocalSync(problem);
    const ctx = load();
    if (guarded && ctx.workSource !== WORK_FROM_PULL_REQUESTS) refuseLocalSync('gh could not list the pull requests: log in with gh auth login, and leave BOTSMAN_NO_GH unset');
    try { await cmdSyncLinear(ctx, dry); } catch (e: any) { console.error(e.message); process.exit(1); }
    break;
  }
  case 'regatta':
    // Only the start asks who has the task. The rest would spend a candidate's time on GitHub.
    if (REGATTA.includes(positional[0]) && positional[0] !== 'start') process.env.BOTSMAN_NO_GH = '1';
    process.exit(await cmdRegatta(load()));
  case 'agents': process.exit(await cmdAgents());
  case 'session-start': cmdSessionStart(); break;
  case 'init': process.exit(cmdInit());
  case 'uninstall': process.exit(cmdUninstall());
  case 'version': case '--version': case '-v': console.log(VERSION); break;
  case 'config': {
    const key = positional[0];
    const v = key ? key.split('.').reduce((o: any, k) => o?.[k], CFG) : CFG;
    console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
    break;
  }
  case 'generate': {
    const ctx = load();
    const files = [genBoard(ctx), genRoadmap(ctx), genCoverage(ctx), genDecisionIndex(ctx)];
    for (const f of files) console.log('wrote', rel(f));
    break;
  }
  case 'json': {
    const ctx = load();
    emit('json', { work_source: ctx.workSource, tasks: [...ctx.tasks.values()].map(t => taskJson(ctx, t)), epics: [...ctx.epics.values()].map(e => ({ id: e.id, title: e.title, prefix: e.prefix, depends_on: e.dependsOn, discussed: e.discussed, verified: e.verified })) });
    break;
  }
  default:
    if (cmd && !NO_PROJECT) console.error(`unknown command "${cmd}"\n`);
    console.log(`botsman — delivery planning helper

Setup
  init [--name NAME] [--base BRANCH] [--agent claude|codex|both] [--linear] [--github] [--update]
                              set botsman up in the current folder: config, script, skill, agent roles, templates,
                              hook and .gitignore lines. --agent picks the coding agent (default: the ones already
                              set up here, else Claude Code). Run it from the package: npx botsman@latest init
                              Existing files are kept; --update overwrites the script, the skill and the roles.
  uninstall [--yes]           list what would be removed (the script, the skill, the roles, the hook, the CLAUDE.md
                              section, the .gitignore lines); --yes removes it. The plan and the config stay.
  version                     the version of this script

Plan
  check [--coverage] [--staging [KEY]]  validate tasks, decisions, questions, links, AC, gates and the graph (exit 1 on errors)
  add [EPIC] "Title" [--kind K] [--area A] [--size small|standard] [--touches a,b] [--blocked-by ID,ID]
                              one new task from the template, with the next free ID (the epic defaults to config ids.backlog_epic)
  epic add "Title" [--prefix XXX] [--depends-on E01,E02] [--groups 3,4] [--modules a,b]
                              one new epic from the template, with the next free epic ID and its own task prefix
  epic [EPIC]                 all epics with breakdown waves, or one epic: tasks, exit criteria, criteria gaps, verification
  affected <DECISION>         tasks that wait on, use, or share modules with a decision
  generate                    write BOARD.md, ROADMAP.md, COVERAGE.md and the decisions index (local only)
  board [--serve [--port N]]  the board as one HTML page in .botsman/work/board.html, or served on this machine and read fresh on every load
  intake [--scaffold] [--architecture]
                              where the project stands before the first epic: the requirements document and its
                              empty sections, open points, criteria, modules, and the next step. --scaffold creates
                              the requirements document from its template; --architecture also the overview.
  criteria [add "Group" "Text" ["Text"…]]
                              list the requirement criteria, or add some to a group with the next free IDs
  inbox [who]                 what waits on a person: questions, decisions, reviews, idle claims, epics to verify

Parallel breakdown
  next-id <PREFIX|EPIC|${Q_PREFIX}|${NEW_DEC}> [n]        next free IDs (repo + staging + reservations)
  reserve <PREFIX|EPIC|${Q_PREFIX}|${NEW_DEC}> [n] --for KEY   reserve IDs for a planner agent (locked, safe in parallel)
  stage-list                  what planner agents staged in .botsman/staging/
  stage-apply <KEY|all> [--force]        move a staged set into the repo (refuses on check errors)

Work
  next [area]                 ready tasks ranked by the graph, what is one step away, what holds the most work, idle claims
  show <TASK>                 state, decisions to apply (must / in scope / general), contracts, plan, criteria
  gate <breakdown|take|plan|done> <ID>   the hard gate before each step (exit 1 on fail)
                              gate take <TASK> --take-over passes a task someone else holds, once they agreed
  brief <TASK|EPIC>           write .botsman/work/<ID>/brief.md for an implementer or planner agent
  review-pack <TASK>          write .botsman/work/<ID>/review-pack.md for the reviewer agent
  pr-body <TASK>              pull request body
  approve <TASK> --by WHO --words TEXT
                              record a person's yes to this version of the plan; a later change to it needs a new yes
  ledger <TASK> [--add TEXT | --ruling TEXT [--architectural] | --promote Rn --to DECISION]
  conflicts [TASK]            files and modules shared with work in flight (plans, branch diffs, PRs)
  agents [--pick N]           the coding agents on this computer: signed in, models, what their fence holds, a line-up to propose
  agents check [NAME…]        try the fence of an agent in an empty folder, with a small model
  agents accept <NAME> --by WHO --words TEXT        record a person's yes to an agent whose fence is loose
  regatta <TASK> [--candidates N] [--focus TEXT]…   several candidates for one approved task, from the same commit
  regatta <TASK> --with AGENT[:MODEL],…             the same, with agents that the script starts itself ("last": those of last time)
  regatta ideas <TASK> --with AGENT[:MODEL],… [--problem FILE]
                              before there is a plan: each agent looks for a way to solve the task and tries it out
  regatta run <TASK>          start those agents, stop each at its time, take their results; ends when all are done
  regatta <status|resume|verify|cancel> <TASK>      where a run stands and the next step; check the submitted commits; stop
  regatta adopt <TASK> <C> --by WHO --words TEXT    put the chosen candidate on the task branch (safe to run again)
  regatta clean <TASK> [--yes] [--force]            list, then remove, the worktrees and branches of finished runs
  regatta begin <TASK> <C> [--model M] [--again] · submit <TASK> <C> --commit SHA [--report FILE] [--usage TEXT]
          | --timed-out | --failed WHY · exec <TASK> <C> -- COMMAND · evaluate <TASK> --file FILE
                              the steps the skill and the agents take in between
  evidence <EPIC|TASK> [--run]   the test files behind finished work; --run runs each again with config verify.test_command
  standup [--since 24h]       done, in flight, ready, plan changes and what needs attention
  sync linear [--dry-run]     mirror epics and tasks to Linear (key in LINEAR_API_KEY or .env; settings in config linear)
  sync github [--dry-run]     mirror tasks to GitHub Issues through gh (settings in config github)
  session-start               short context for the SessionStart hook
  config [key]                the merged .botsman/config.json
  json                        every task with its computed state, and the epics, as JSON

check, next, show, epic, gate, conflicts, add, inbox, evidence, board, agents and regatta status also take --json. Every JSON output carries "schema": ${FORMAT}.
Set BOTSMAN_NO_GH=1 to skip reading pull requests from GitHub.`);
    if (cmd && !NO_PROJECT) process.exit(1);
}
