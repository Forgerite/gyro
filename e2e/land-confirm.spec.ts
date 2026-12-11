import { expect, test } from '@playwright/test';
import { landable, merged, openPlan } from './work-plan';

/** Land it asks once more, with a Confirm button beside it: no card, no list of what it will do. */
test.describe('Confirming Land it', () => {
  test('puts Confirm beside Land it, with nothing else to read', async ({ page }) => {
    await openPlan(page, landable);
    const plan = page.getByRole('region', { name: 'Session lifecycle' });
    const landIt = plan.getByRole('button', { name: 'Land it' });
    await landIt.click();
    const confirm = plan.getByRole('button', { name: 'Confirm' });
    await expect(confirm).toBeVisible();
    await expect(landIt).toHaveAttribute('aria-pressed', 'true');

    // Side by side, on one line.
    const [a, b] = [(await landIt.boundingBox())!, (await confirm.boundingBox())!];
    expect(b.y).toBe(a.y);
    expect(b.x).toBeGreaterThanOrEqual(a.x + a.width);

    // No teardown card: no heading, no list of steps, no warning.
    await expect(plan.getByRole('heading')).toHaveCount(0);
    await expect(plan.getByRole('list')).toHaveCount(1); // the track
    await expect(plan.getByRole('alert')).toHaveCount(0);
  });

  test('Land it pressed again takes the Confirm away', async ({ page }) => {
    const { fake } = await openPlan(page, landable);
    const plan = page.getByRole('region', { name: 'Session lifecycle' });
    const landIt = plan.getByRole('button', { name: 'Land it' });
    await landIt.click();
    await landIt.click();
    await expect(plan.getByRole('button', { name: 'Confirm' })).toHaveCount(0);
    await expect(landIt).toHaveAttribute('aria-pressed', 'false');
    expect(fake.posts).toEqual([]);
  });

  test('Confirm lands the worktree, remote branch and all', async ({ page }) => {
    const { fake } = await openPlan(page, landable);
    const plan = page.getByRole('region', { name: 'Session lifecycle' });
    await plan.getByRole('button', { name: 'Land it' }).click();
    await plan.getByRole('button', { name: 'Confirm' }).click();
    await expect.poll(() => fake.posts).toEqual([{ to: 'land', body: { path: fake.path, ack: true, deleteRemote: true } }]);
    await expect(plan.getByRole('button', { name: 'Confirm' })).toHaveCount(0);
  });

  // Uncommitted files keep a branch from landing, unless its PR has merged already (on GitHub, say).
  test('says on the button that uncommitted files go with the worktree', async ({ page }) => {
    await openPlan(page, { ...merged, wt: { ...merged.wt, git: { ...merged.wt.git, dirty: 2 } } });
    const plan = page.getByRole('region', { name: 'Session lifecycle' });
    await plan.getByRole('button', { name: 'Land it' }).click();
    await expect(plan.getByRole('button', { name: 'Discard 2 files' })).toBeVisible();
  });
});
