import { expect, test, type Locator, type Page } from '@playwright/test';
import { evaluatePlan } from '../server/plan.mjs';
import { DEMO_REPO } from './fixture.mjs';

/**
 * The Session tab's stage track: seven steps in a row, each with a few words of status and the full
 * sentence on hover. The fixture has no work session, so the snapshot gets one, its plan evaluated by
 * the server's own evaluatePlan from the git and PR state each scenario describes.
 */
type Scenario = Parameters<typeof evaluatePlan>[0];

/** The panel's default width (DETAIL_DEFAULT in web/src/app/app.ts). */
const DEFAULT_WIDTH = 440;

const session = { base: 'main', status: 'active', pr: null as number | null, branch: 'stage-demo', issue: null };
const upToDate = { exists: true, ahead: 0, behind: 0 };

/** Uncommitted files, a commit, behind main and one to push: Commit, Rebase and Push all get buttons. */
const everythingPending: Scenario = {
  wt: { git: { dirty: 2, unmerged: 1, behindBase: 3, baseRef: 'origin/main', upstream: { exists: true, ahead: 1, behind: 0 } }, pr: null },
  session, prState: null, macro: null,
};
const checksFailing: Scenario = {
  wt: { git: { dirty: 0, unmerged: 2, behindBase: 0, baseRef: 'origin/main', upstream: upToDate }, pr: { number: 24, checks: 'fail' } },
  session: { ...session, pr: 24 }, prState: null, macro: null,
};
/** Merged: the branch has nothing beyond main any more, but its commits went in. */
const merged: Scenario = {
  wt: { git: { dirty: 0, unmerged: 0, behindBase: 0, baseRef: 'origin/main', upstream: upToDate }, pr: null },
  session: { ...session, pr: 24 }, prState: { state: 'MERGED' }, macro: null,
};

/** Opens the demo worktree as a Gyro session with `sc`'s plan, the detail panel `width` px wide. */
async function openPlan(page: Page, sc: Scenario, width = DEFAULT_WIDTH): Promise<Locator> {
  await page.addInitScript((w) => localStorage.setItem('gyro.detailWidth', String(w)), width);
  await page.route('**/api/snapshot', async (route) => {
    const res = await route.fetch();
    const snap = await res.json();
    const ws = snap.workspaces.find((w: { name: string }) => w.name === DEMO_REPO);
    const wt = ws.worktrees[0];
    Object.assign(wt, { isMain: false, gyro: true, name: 'stage-demo', branch: 'stage-demo' });
    wt.work = { session: { ...sc.session, path: wt.path, repo: ws.path }, plan: evaluatePlan(sc as never), macro: null };
    wt.pr = sc.wt.pr ? { ...sc.wt.pr, url: '#', title: 'Demo', draft: false } : null;
    await route.fulfill({ response: res, json: snap });
  });
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.goto('/');
  await page.getByRole('main').getByText('stage-demo').first().click();
  return page.getByRole('list', { name: /^Plan:/ });
}

const steps = (track: Locator) => track.getByRole('listitem');
const status = (track: Locator, i: number) => steps(track).nth(i).locator('.detail');
/** Each step's [name, short status]: the status is the text before the screen-reader sentence. */
const rows = (track: Locator) => steps(track).evaluateAll((lis) => lis.map((li) => {
  const name = li.cloneNode(true) as HTMLElement;
  name.querySelectorAll('.detail, .run').forEach((el) => el.remove());
  return [name.textContent!.trim(), li.querySelector('.detail')!.firstChild!.textContent!.trim()];
}));

test.describe('The stage track', () => {
  test('names each step in a word and gives it a short status', async ({ page }) => {
    const track = await openPlan(page, checksFailing);
    expect(await rows(track)).toEqual([
      ['Commit', '2 commits'],
      ['Rebase', 'current'],
      ['Push', 'pushed'],
      ['PR', '#24'],
      ['Merge', 'checks fail'],
      ['Remove', '—'],
      ['Archive', '—'],
    ]);
  });

  test('keeps the full sentence for the tooltip and screen readers', async ({ page }) => {
    const track = await openPlan(page, checksFailing);
    await expect(status(track, 4)).toHaveAttribute('title', 'checks are failing on PR #24');
    await expect(status(track, 4)).toContainText('checks fail: checks are failing on PR #24');
  });

  test('counts a merged branch as committed', async ({ page }) => {
    const track = await openPlan(page, merged);
    expect((await rows(track))[0]).toEqual(['Commit', 'merged']);
    await expect(steps(track).first()).toHaveClass(/\bdone\b/);
  });

  test('fits the panel at its default width: no status breaks mid-word, no button leaves the card or covers another', async ({ page }) => {
    const track = await openPlan(page, everythingPending, DEFAULT_WIDTH);
    const buttons = track.getByRole('button');
    await expect(buttons).toHaveText(['Commit', 'Rebase', 'Push']);

    // Each word of each status sits on one line: wrapping only ever happens between words.
    const broken = await track.locator('.detail').evaluateAll((els) => els.flatMap((el) => {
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
    expect(broken).toEqual([]);

    // Each step's name ends before the next one starts.
    const names = await steps(track).evaluateAll((lis) => lis.map((li) => {
      const text = [...li.childNodes].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim())!;
      const r = document.createRange();
      r.selectNodeContents(text);
      const box = r.getBoundingClientRect();
      return { left: box.left, right: box.right };
    }));
    for (let i = 1; i < names.length; i++) expect(names[i].left).toBeGreaterThan(names[i - 1].right);

    const card = (await track.boundingBox())!;
    const boxes = await Promise.all((await buttons.all()).map((b) => b.boundingBox().then((x) => x!)));
    for (const b of boxes) {
      expect(b.x).toBeGreaterThanOrEqual(card.x);
      expect(b.x + b.width).toBeLessThanOrEqual(card.x + card.width);
    }
    for (let i = 1; i < boxes.length; i++) expect(boxes[i].x).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width);
    // Nor is a label cut short inside its button.
    for (const b of await buttons.all()) expect(await b.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });

  test('keeps the last step\'s button inside the card', async ({ page }) => {
    const track = await openPlan(page, merged, DEFAULT_WIDTH);
    const archive = track.getByRole('button', { name: 'Archive' });
    await expect(archive).toHaveAttribute('title', 'Archive the session');
    const card = (await track.boundingBox())!;
    const b = (await archive.boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(card.x + card.width);
  });
});
