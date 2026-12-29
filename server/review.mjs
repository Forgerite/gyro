// Smart feature: "Integration review", run after a rebase. Git only notices textual conflicts; this
// asks headless claude whether trunk's incoming changes break or change the meaning of the branch's
// work (a renamed function the branch still calls, a changed signature, a moved file, a feature
// trunk removed that the branch extends). It fixes what it is sure of and asks the user the rest:
// questions come back structured, and the Ship run waits for the answers (see /api/work/answer).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { git, runClaude } from './smart.mjs';

const exec = promisify(execFile);

const TIMEOUT_MS = 15 * 60_000;
/** Rounds of questions before Claude has to decide on its own (and say so as a concern). */
export const MAX_ROUNDS = 3;
const MAX_QUESTIONS = 4;

const ALLOWED = [
  'Read', 'Edit', 'Write', 'Glob', 'Grep',
  'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)', 'Bash(git grep:*)',
  'Bash(git merge-base:*)', 'Bash(git rev-parse:*)', 'Bash(git ls-files:*)',
  // Cheap checks the project may have; anything else (tests that start servers, installs) stays out.
  'Bash(npm run build:*)', 'Bash(npm run typecheck:*)', 'Bash(npm run type-check:*)', 'Bash(npm run lint:*)',
  'Bash(npm run check:*)', 'Bash(npm exec tsc:*)', 'Bash(npx tsc:*)', 'Bash(node --check:*)',
];
/** The review only edits files: Gyro commits what it fixed, and history stays as the rebase left it. */
const DISALLOWED = [
  'Bash(git commit:*)', 'Bash(git add:*)', 'Bash(git rm:*)', 'Bash(git restore:*)', 'Bash(git stash:*)', 'Bash(git rebase:*)',
  'Bash(git reset:*)', 'Bash(git push:*)', 'Bash(git checkout:*)', 'Bash(git switch:*)', 'Bash(git merge:*)', 'Bash(git cherry-pick:*)',
];

const OUTPUT = [
  'End your reply with one fenced ```json block, and nothing after it, shaped like this:',
  '```json',
  '{',
  '  "summary": "One or two sentences: what trunk changed that matters to this branch (or that nothing does).",',
  '  "fixes": [{ "what": "What you changed and why", "files": ["path/relative/to/repo"] }],',
  '  "concerns": ["A risk you could not rule out that needs no decision, e.g. a check you could not run"],',
  '  "questions": [{ "id": "q1", "question": "A question only the author can answer", "context": "Why it matters: the trunk change and the branch code involved, with file names", "options": ["A likely answer", "Another"] }],',
  '  "commitMessage": "A one-line commit subject for your fixes, imperative mood (omit if no fixes)"',
  '}',
  '```',
].join('\n');

function firstPrompt({ branch, trunk, oldBase, trunkSha }) {
  return [
    `The branch \`${branch}\` was just rebased onto \`${trunk}\`. Git only catches textual conflicts; your job is the semantic check:`,
    `do trunk's incoming changes break, or change the meaning of, the work on this branch?`,
    '',
    `- What trunk brought in: \`git log --oneline ${oldBase}..${trunkSha}\` and \`git diff ${oldBase} ${trunkSha}\`.`,
    `- This branch's work: \`git log --oneline ${trunkSha}..HEAD\`, \`git diff ${trunkSha} HEAD\`, plus any uncommitted changes (\`git diff HEAD\`, \`git status\`).`,
    '',
    'Look for interactions: functions, types, exports, routes, schemas, config keys, CSS classes or files that trunk renamed,',
    'removed, moved or changed the signature or behaviour of, and that the branch uses, extends or duplicates; work both sides did',
    'differently; assumptions in the branch that trunk no longer holds. Read the code at HEAD to confirm before you claim a break.',
    'If the project has a quick type-check, build or lint script (see package.json), run it and compare against what trunk alone would show.',
    '',
    'Fix what you are confident about by editing files (keep fixes minimal and in the branch\'s style). Do not commit, stage,',
    'stash, reset or switch branches: Gyro commits your fixes. Ask a question only when the right answer depends on what the',
    'author intended and the code cannot tell you (e.g. trunk removed a feature the branch extends: port it or drop it?).',
    `Ask at most ${MAX_QUESTIONS}, each answerable on its own, with likely answers as options. If nothing matters, say so and leave the lists empty.`,
    '',
    OUTPUT,
  ].join('\n');
}

function answerPrompt({ branch, trunk, oldBase, trunkSha, round, prior, answers }) {
  const qa = prior.questions.map((q) => {
    const a = answers.find((x) => x.id === q.id)?.answer?.trim();
    return `- ${q.question}\n  Answer: ${a || '(no answer: use your judgement, and note what you chose as a concern)'}`;
  });
  const last = round >= MAX_ROUNDS;
  return [
    `You are continuing a semantic review of \`${branch}\`, just rebased onto \`${trunk}\` (incoming: \`${oldBase}..${trunkSha}\`;`,
    `the branch's work: \`${trunkSha}..HEAD\` plus uncommitted changes). Your earlier pass found:`,
    '',
    `Summary: ${prior.summary || '(none)'}`,
    ...(prior.fixes.length ? ['Fixes already made (they are in the working tree, uncommitted):', ...prior.fixes.map((f) => `- ${f.what}`)] : []),
    ...(prior.concerns.length ? ['Concerns:', ...prior.concerns.map((c) => `- ${c}`)] : []),
    '',
    'You asked the author, who answered:',
    ...qa,
    '',
    'Act on the answers: make the edits they call for (same rules: edit files only, do not commit, stage, stash, reset or switch',
    'branches), and re-check anything they affect. In your JSON, list every fix in the working tree, the earlier ones included,',
    last
      ? 'and ask no more questions: decide anything still open yourself and list what you decided under concerns.'
      : `and ask a further question only if an answer opened one you truly cannot settle (at most ${MAX_QUESTIONS}).`,
    '',
    OUTPUT,
  ].join('\n');
}

const str = (v, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Claude's JSON block, normalized; falls back to its prose so a malformed reply still reports something. */
export function parseReview(text) {
  const raw = text ?? '';
  const blocks = [...raw.matchAll(/```json\s*([\s\S]*?)```/g)];
  let data = null;
  for (const b of blocks.reverse()) {
    try { data = JSON.parse(b[1]); break; } catch { /* try the one before */ }
  }
  if (!data || typeof data !== 'object') {
    return {
      summary: str(raw.replace(/```[\s\S]*?```/g, ''), 600) || 'The review gave no answer.',
      fixes: [], questions: [], commitMessage: '',
      concerns: ['The review did not return a structured result, so its findings could not be checked.'],
    };
  }
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    summary: str(data.summary, 1000),
    fixes: list(data.fixes)
      .map((f) => (typeof f === 'string' ? { what: str(f), files: [] } : { what: str(f?.what), files: list(f?.files).map((p) => str(p, 500)).filter(Boolean) }))
      .filter((f) => f.what),
    concerns: list(data.concerns).map((c) => str(c)).filter(Boolean),
    questions: list(data.questions).slice(0, MAX_QUESTIONS)
      .map((q, i) => ({
        id: str(q?.id, 40) || `q${i + 1}`,
        question: str(q?.question, 1000),
        context: str(q?.context),
        options: list(q?.options).map((o) => str(o, 300)).filter(Boolean).slice(0, 5),
      }))
      .filter((q) => q.question),
    commitMessage: str(data.commitMessage, 200).split(/\r?\n/)[0],
  };
}

/** Paths with uncommitted changes (staged, unstaged or untracked), repo-relative. */
export async function dirtyPaths(path) {
  // Not git(): it trims, and the first entry's status starts with a space.
  const out = (await exec('git', ['status', '--porcelain', '-z', '--untracked-files=all'], { cwd: path, windowsHide: true, maxBuffer: 16 << 20 })
    .catch(() => ({ stdout: '' }))).stdout;
  const parts = out.split('\0');
  const paths = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.length < 4) continue;
    paths.push(p.slice(3));
    if (p[0] === 'R' || p[0] === 'C') i++; // the rename's source follows
  }
  return paths;
}

/**
 * Commit the review's fixes: only files it says it edited, that weren't already uncommitted work
 * before it ran (those stay the user's), and that really changed. Returns the commit or why not.
 */
export async function commitFixes(path, review, { trunk, dirtyBefore }) {
  const nowDirty = new Set(await dirtyPaths(path));
  if (!nowDirty.size) return { commit: null, leftUncommitted: [] };
  const before = new Set(dirtyBefore);
  const norm = (p) => p.replace(/\\/g, '/').replace(/^\.\//, '');
  const claimed = new Set(review.fixes.flatMap((f) => f.files).map(norm));
  const files = [...nowDirty].filter((p) => claimed.has(p) && !before.has(p));
  const leftUncommitted = [...nowDirty].filter((p) => !before.has(p) && !files.includes(p));
  if (!files.length) return { commit: null, leftUncommitted };
  const subject = review.commitMessage || `Adapt to the latest ${trunk}`;
  const body = [
    `Adjusts this branch to changes on ${trunk}, found by Gyro's integration review after the rebase:`,
    '',
    ...review.fixes.map((f) => `- ${f.what}`),
  ].join('\n');
  await git(path, 'add', '--', ...files);
  await git(path, 'commit', '-m', subject, '-m', body, '--only', '--', ...files);
  const short = await git(path, 'rev-parse', '--short', 'HEAD');
  return { commit: { short, subject, files }, leftUncommitted };
}

/**
 * One review pass. `answers` (with `prior`) continues an earlier pass that asked questions.
 * Resolves with the parsed review plus { round, waiting, commit, leftUncommitted, ctx }: when
 * `waiting`, nothing is committed yet and `ctx` is what a later pass needs to pick it up.
 */
export async function reviewIntegration(ctx, { prior = null, answers = [] } = {}) {
  const round = prior ? (ctx.round ?? 1) + 1 : 1;
  const prompt = prior ? answerPrompt({ ...ctx, round, prior, answers }) : firstPrompt(ctx);
  const run = await runClaude(ctx.path, prompt, {
    tools: ['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep'],
    allowed: ALLOWED,
    disallowed: DISALLOWED,
    timeoutMs: TIMEOUT_MS,
    env: { GIT_EDITOR: 'true', GIT_TERMINAL_PROMPT: '0' },
  });
  const review = run.timedOut
    ? { summary: 'The integration review ran out of time.', fixes: prior?.fixes ?? [], questions: [], commitMessage: '', concerns: ['Nothing was checked for semantic breaks; review the rebase yourself.'] }
    : parseReview(run.result?.result);
  if (round >= MAX_ROUNDS) review.questions = [];
  // Earlier rounds' Q&A, so the final report says what was decided.
  const decided = [
    ...(prior?.decided ?? []),
    ...(prior?.questions ?? []).map((q) => ({ question: q.question, answer: answers.find((a) => a.id === q.id)?.answer?.trim() || '' })),
  ];
  const cost = (prior?.costUsd ?? 0) + (run.result?.total_cost_usd ?? 0);
  const out = { ...review, decided, round, costUsd: cost || null, ctx: { ...ctx, round } };
  if (review.questions.length) return { ...out, waiting: true, commit: null, leftUncommitted: [] };
  return { ...out, waiting: false, ...(await commitFixes(ctx.path, review, ctx)) };
}
