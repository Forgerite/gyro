import { expect, test } from '@playwright/test';
import { DEFAULT_WIDTH, brokenWords, checksFailing, everythingPending, merged, openPlan, rows, run, status, steps } from './work-plan';

/**
 * The Session tab's stage track: seven steps in a row, each with a few words of status and the full
 * sentence on hover. The plans come from the server's own evaluatePlan (see work-plan.ts).
 */
test.describe('The stage track', () => {
  test('names each step in a word and gives it a short status', async ({ page }) => {
    const { track } = await openPlan(page, checksFailing);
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
    const { track } = await openPlan(page, checksFailing);
    await expect(status(track, 4)).toHaveAttribute('title', 'checks are failing on PR #24');
    await expect(status(track, 4)).toContainText('checks fail: checks are failing on PR #24');
  });

  test('counts a merged branch as committed', async ({ page }) => {
    const { track } = await openPlan(page, merged);
    expect((await rows(track))[0]).toEqual(['Commit', 'merged']);
    await expect(steps(track).first()).toHaveClass(/\bdone\b/);
  });

  test('fits the panel at its default width: no status breaks mid-word, no button leaves the card or covers another', async ({ page }) => {
    const { track } = await openPlan(page, everythingPending, { width: DEFAULT_WIDTH });
    const buttons = track.getByRole('button');
    await expect(buttons).toHaveText(['Commit', 'Rebase', 'Push']);

    expect(await brokenWords(track)).toEqual([]);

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
    const { track } = await openPlan(page, merged, { width: DEFAULT_WIDTH });
    const archive = track.getByRole('button', { name: 'Archive' });
    await expect(archive).toHaveAttribute('title', 'Archive the session');
    const card = (await track.boundingBox())!;
    const b = (await archive.boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(card.x + card.width);
  });

  test('shows a run\'s progress on the track itself, not in a second list', async ({ page }) => {
    const { track } = await openPlan(page, everythingPending, { run: run('ship', [
      { key: 'commit', status: 'done', detail: 'abc1234 Shorten the step statuses' },
      { key: 'sync', status: 'running', detail: 'Claude is stashing, rebasing, resolving any conflicts and reapplying your changes…' },
    ]) });
    expect((await rows(track)).slice(0, 3)).toEqual([['Commit', 'done'], ['Rebase', 'rebasing…'], ['Push', '1 to push']]);
    await expect(steps(track).nth(1)).toHaveAttribute('aria-current', 'step');
    expect(await brokenWords(track)).toEqual([]);
    await expect(status(track, 1)).toHaveAttribute('title', /^Claude is stashing/);
    // The track is the only list in the plan, and no step offers its own button mid-run.
    await expect(page.getByRole('region', { name: 'Session lifecycle' }).getByRole('list')).toHaveCount(1);
    await expect(track.getByRole('button')).toHaveCount(0);
  });

  test('reports a failed run in one line under the track, until dismissed', async ({ page }) => {
    const error = 'CONFLICT in server/plan.mjs. Open the session terminal to finish the rebase. Nothing is lost: the old tip is saved as gyro-backup/1.';
    const { track } = await openPlan(page, everythingPending, { run: run('ship', [
      { key: 'commit', status: 'done', detail: null },
      { key: 'sync', status: 'failed', detail: error },
    ], { error }) });
    expect((await rows(track)).slice(0, 2)).toEqual([['Commit', 'done'], ['Rebase', 'failed']]);
    const alert = page.getByRole('alert');
    await expect(alert).toContainText(`Rebase failed: ${error}`);
    await alert.getByRole('button', { name: 'dismiss' }).click();
    await expect(alert).toHaveCount(0);
    // Back to the plan: Rebase shows how far behind it is again.
    expect((await rows(track))[1]).toEqual(['Rebase', '3 behind']);
  });
});
