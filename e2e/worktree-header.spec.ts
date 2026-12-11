import { expect, test } from '@playwright/test';
import { openPlan, shipped } from './work-plan';

test.describe('The worktree panel\'s header', () => {
  test('leaves all git to the Git tab and the PR to the PR tab', async ({ page }) => {
    // Uncommitted files, and a commit to push and one to pull: every kind of git fact there is.
    await openPlan(page, { ...shipped, wt: { ...shipped.wt, git: { ...shipped.wt.git, dirty: 2, upstream: { exists: true, ahead: 1, behind: 1 } } } });
    const header = page.getByRole('complementary', { name: 'Details' }).locator('header').first();
    await expect(header.getByRole('heading', { name: 'stage-demo' })).toBeVisible();
    await expect(header.getByRole('img', { name: /uncommitted|unmerged|^PR #/ })).toHaveCount(0);
    await expect(header).not.toContainText(/[±↑↓]|#25/);
    // The Git tab still carries the counts.
    await expect(page.getByRole('tab', { name: /^Git/ })).toContainText('±2');
  });

  test('puts the breadcrumb, the title and the shortcuts on one line, without the branch', async ({ page }) => {
    await openPlan(page, shipped);
    const header = page.getByRole('complementary', { name: 'Details' }).locator('header').first();
    const parts = [
      header.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('button', { name: 'demo' }),
      header.getByRole('heading', { name: 'stage-demo' }),
      header.getByRole('button', { name: 'Open in VS Code' }),
      header.getByRole('button', { name: 'Open folder' }),
    ];
    const middles = await Promise.all(parts.map(async (l) => { const b = (await l.boundingBox())!; return b.y + b.height / 2; }));
    for (const m of middles) expect(Math.abs(m - middles[0])).toBeLessThanOrEqual(2);
    // Neither the branch nor the base it goes to.
    await expect(header).not.toContainText('→');
    await expect(header).not.toContainText('main');
  });
});
