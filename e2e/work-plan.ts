// Shared by the specs that drive a work session's plan: a Gyro session in the fixture's demo
// worktree, whose plan (from the server's own evaluatePlan) and latest run the test controls.
import { type Locator, type Page } from '@playwright/test';
import { evaluatePlan } from '../server/plan.mjs';
import { DEMO_REPO } from './fixture.mjs';

export type Scenario = Parameters<typeof evaluatePlan>[0];

/** The panel's default width (DETAIL_DEFAULT in web/src/app/app.ts). */
export const DEFAULT_WIDTH = 440;

const session = { base: 'main', status: 'active', pr: null as number | null, branch: 'stage-demo', issue: null };
const upToDate = { exists: true, ahead: 0, behind: 0 };

/** Uncommitted files, a commit, behind main and one to push: Commit, Rebase and Push all get buttons. */
export const everythingPending: Scenario = {
  wt: { git: { dirty: 2, unmerged: 1, behindBase: 3, baseRef: 'origin/main', upstream: { exists: true, ahead: 1, behind: 0 } }, pr: null },
  session, prState: null, macro: null,
};
/** After Ship it: committed, on top of main, pushed, PR #25 open with its checks running. */
export const shipped: Scenario = {
  wt: { git: { dirty: 0, unmerged: 2, behindBase: 0, baseRef: 'origin/main', upstream: upToDate }, pr: { number: 25, checks: 'pending' } },
  session: { ...session, pr: 25 }, prState: null, macro: null,
};
/** Shipped and clean: PR #25's checks pass and nothing waits on review, so Land it is ready. */
export const landable: Scenario = {
  wt: { git: { dirty: 0, unmerged: 2, behindBase: 0, baseRef: 'origin/main', upstream: upToDate }, pr: { number: 25, checks: 'pass' } },
  session: { ...session, pr: 25 }, prState: null, macro: null,
};
export const checksFailing: Scenario = {
  wt: { git: { dirty: 0, unmerged: 2, behindBase: 0, baseRef: 'origin/main', upstream: upToDate }, pr: { number: 24, checks: 'fail' } },
  session: { ...session, pr: 24 }, prState: null, macro: null,
};
/** Merged: the branch has nothing beyond main any more, but its commits went in. */
export const merged: Scenario = {
  wt: { git: { dirty: 0, unmerged: 0, behindBase: 0, baseRef: 'origin/main', upstream: upToDate }, pr: null },
  session: { ...session, pr: 24 }, prState: { state: 'MERGED' }, macro: null,
};

export type RunStep = { key: string; status: 'running' | 'waiting' | 'done' | 'skipped' | 'failed'; detail?: string | null };
export type Run = ReturnType<typeof run>;

/**
 * A run as the server reports it (WorkMacro): the steps it has reached so far. It has failed if a step
 * did, waits if a step waits on the user, and is running until `finished`. Each run is told apart by
 * `startedAt`. `review` is the integration review its rebase got.
 */
export function run(macro: string, steps: RunStep[], { startedAt = 1, error = null as string | null, finished = false, review = null as Review | null } = {}) {
  const failed = steps.find((s) => s.status === 'failed');
  const waiting = steps.find((s) => s.status === 'waiting');
  return {
    macro, status: failed ? 'failed' : waiting ? 'waiting' : finished ? 'done' : 'running', step: failed?.key ?? waiting?.key ?? null,
    error: error ?? failed?.detail ?? null, needsAck: false, review, startedAt, finishedAt: failed || finished ? startedAt + 1 : null,
    steps: steps.map((s) => ({ detail: null, ...s, label: s.key, at: startedAt })),
  };
}

/** An integration review (IntegrationReview), with empty lists unless given. */
export type Review = ReturnType<typeof review>;
export function review(r: Partial<{
  summary: string; fixes: { what: string; files: string[] }[]; concerns: string[];
  questions: { id: string; question: string; context: string; options: string[] }[];
  decided: { question: string; answer: string }[]; commit: { short: string; subject: string; files: string[] } | null; stopped: boolean;
}>) {
  const questions = r.questions ?? [];
  return { summary: '', fixes: [], concerns: [], decided: [], commit: null, round: 1, ...r, questions, waiting: questions.length > 0 };
}

/** What the fake server serves and what it was sent. Change `scenario` or `run`; the next poll picks it up. */
export interface FakeWork {
  path: string;
  scenario: Scenario;
  run: Run | null;
  /** Each POST to /api/work/*: its path after /api/work/ and its body. */
  posts: { to: string; body: Record<string, unknown> }[];
  /** Snapshots served so far, to wait for the next poll. */
  snapshots: number;
}

/**
 * Opens the demo worktree as a Gyro session with `scenario`'s plan, the detail panel `width` px wide.
 * Ship it, Land it and the step buttons only record what they send: the test plays the server's part
 * by setting `run`.
 */
export async function openPlan(page: Page, scenario: Scenario, { width = DEFAULT_WIDTH, run = null as Run | null } = {}) {
  const fake: FakeWork = { path: '', scenario, run, posts: [], snapshots: 0 };
  await page.addInitScript((w) => localStorage.setItem('gyro.detailWidth', String(w)), width);
  await page.route('**/api/snapshot', async (route) => {
    const res = await route.fetch();
    const snap = await res.json();
    const ws = snap.workspaces.find((w: { name: string }) => w.name === DEMO_REPO);
    const wt = ws.worktrees[0];
    const sc = fake.scenario;
    fake.path = wt.path;
    Object.assign(wt, { isMain: false, gyro: true, name: 'stage-demo', branch: 'stage-demo' });
    // The scenario's git state is the worktree's, not just its plan's: the tiles and tabs read it too.
    wt.git = { ...wt.git, ...sc.wt.git, trunk: 'main' };
    wt.work = { session: { ...sc.session, path: wt.path, repo: ws.path }, plan: evaluatePlan(sc as never), macro: fake.run };
    wt.pr = sc.wt.pr ? { ...sc.wt.pr, url: '#', title: 'Demo', draft: false } : null;
    fake.snapshots++;
    await route.fulfill({ response: res, json: snap });
  });
  await page.route('**/api/work/*', async (route) => {
    fake.posts.push({ to: new URL(route.request().url()).pathname.slice('/api/work/'.length), body: route.request().postDataJSON() });
    await route.fulfill({ json: {} });
  });
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto('/');
  await page.getByRole('main').getByText('stage-demo').first().click();
  return { track: page.getByRole('list', { name: /^Plan:/ }), fake };
}

export const steps = (track: Locator) => track.getByRole('listitem');
export const status = (track: Locator, i: number) => steps(track).nth(i).locator('.detail');

/** Each step's [name, short status]: the status is the text before the screen-reader sentence. */
export const rows = (track: Locator) => steps(track).evaluateAll((lis) => lis.map((li) => {
  const name = li.cloneNode(true) as HTMLElement;
  name.querySelectorAll('.detail, .run').forEach((el) => el.remove());
  return [name.textContent!.trim(), li.querySelector('.detail')!.firstChild!.textContent!.trim()];
}));

/** Words of a status split across two lines: wrapping should only ever happen between words. */
export const brokenWords = (track: Locator) => track.locator('.detail').evaluateAll((els) => els.flatMap((el) => {
  const text = el.firstChild;
  if (!text || text.nodeType !== Node.TEXT_NODE) return [];
  const out: string[] = [];
  for (const m of text.textContent!.matchAll(/\S+/g)) {
    const r = document.createRange();
    r.setStart(text, m.index!);
    r.setEnd(text, m.index! + m[0].length);
    if (r.getClientRects().length > 1) out.push(m[0]);
  }
  return out;
}));
