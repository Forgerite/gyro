import { expect, test, type Locator } from '@playwright/test';
import { everythingPending, openPlan, rows, run, shipped, steps } from './work-plan';

/**
 * A run (Ship it, or one step's own button) from the press through to its end, shown on the stage
 * track as the dashboard polls. The test plays the server: it checks what was sent, then moves the
 * run along by changing what the next snapshot says (see work-plan.ts).
 */

/** The track's [name, status] rows, retried until they match: each change arrives with a poll. */
const expectRows = (track: Locator, want: string[][]) => expect.poll(async () => (await rows(track)).slice(0, want.length)).toEqual(want);
/** The steps the track points at as the one in hand. */
const current = (track: Locator) => steps(track).and(track.locator('[aria-current="step"]'));

test.describe('A run on the stage track', () => {
  test('Ship it sends the worktree, then the track follows the run step by step', async ({ page }) => {
    const { track, fake } = await openPlan(page, everythingPending);
    const shipIt = page.getByRole('button', { name: 'Ship it' });
    await shipIt.click();
    await expect.poll(() => fake.posts).toEqual([{ to: 'ship', body: { path: fake.path } }]);

    fake.run = run('ship', [{ key: 'commit', status: 'running', detail: 'Claude is writing the commit message…' }]);
    await expectRows(track, [['Commit', 'writing…'], ['Rebase', '3 behind']]);
    await expect(page.getByRole('button', { name: 'Working…' })).toBeDisabled();
    await expect(track.getByRole('button')).toHaveCount(0);

    fake.run = run('ship', [{ key: 'commit', status: 'done' }, { key: 'sync', status: 'running' }]);
    await expectRows(track, [['Commit', 'done'], ['Rebase', 'rebasing…']]);
    await expect(current(track)).toHaveText(/^Rebase/);

    fake.run = run('ship', [{ key: 'commit', status: 'done' }, { key: 'sync', status: 'done' }, { key: 'push', status: 'running' }]);
    await expectRows(track, [['Commit', 'done'], ['Rebase', 'done'], ['Push', 'pushing…']]);

    fake.run = run('ship', [
      { key: 'commit', status: 'done' }, { key: 'sync', status: 'done' }, { key: 'push', status: 'done' }, { key: 'pr', status: 'running' },
    ]);
    await expectRows(track, [['Commit', 'done'], ['Rebase', 'done'], ['Push', 'done'], ['PR', 'opening…']]);

    // Done: the run steps aside, and the track shows the plan as it now stands.
    fake.scenario = shipped;
    fake.run = run('ship', [
      { key: 'commit', status: 'done' }, { key: 'sync', status: 'skipped' }, { key: 'push', status: 'done' }, { key: 'pr', status: 'done' },
    ], { finished: true });
    await expectRows(track, [['Commit', '2 commits'], ['Rebase', 'current'], ['Push', 'pushed'], ['PR', '#25'], ['Merge', 'checks…']]);
    await expect(page.getByRole('button', { name: 'Shipped' })).toBeDisabled();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('a step\'s own button runs just that step, and only that step shows the run', async ({ page }) => {
    const { track, fake } = await openPlan(page, everythingPending);
    await track.getByRole('button', { name: 'Rebase' }).click();
    await expect.poll(() => fake.posts).toEqual([{ to: 'step', body: { path: fake.path, step: 'sync' } }]);

    fake.run = run('step:sync', [{ key: 'sync', status: 'running' }]);
    // Commit and Push keep the plan's statuses; Rebase is the only step in hand.
    await expectRows(track, [['Commit', '2 files'], ['Rebase', 'rebasing…'], ['Push', '1 to push']]);
    await expect(current(track)).toHaveCount(1);
    await expect(current(track)).toHaveText(/^Rebase/);
  });

  test('a failure stays dismissed through later polls, and the next run\'s failure shows again', async ({ page }) => {
    const { track, fake } = await openPlan(page, everythingPending, {
      run: run('ship', [{ key: 'commit', status: 'done' }, { key: 'sync', status: 'failed', detail: 'CONFLICT in README.md' }]),
    });
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('Rebase failed: CONFLICT in README.md');
    await alert.getByRole('button', { name: 'dismiss' }).click();
    await expect(alert).toHaveCount(0);

    // The server still reports that run; a poll later it is still dismissed.
    const seen = fake.snapshots;
    await expect.poll(() => fake.snapshots, { timeout: 8_000 }).toBeGreaterThan(seen);
    await expect(alert).toHaveCount(0);
    await expectRows(track, [['Commit', '2 files'], ['Rebase', '3 behind']]);

    fake.run = run('ship', [{ key: 'commit', status: 'failed', detail: 'nothing to commit' }], { startedAt: 5 });
    await expect(alert).toContainText('Commit failed: nothing to commit');
    await expectRows(track, [['Commit', 'failed']]);
  });
});
