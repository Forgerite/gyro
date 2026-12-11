import { expect, test, type Page } from '@playwright/test';
import { DEMO_REPO } from './fixture.mjs';

/**
 * Replays the fixture's recorded run (see fixture.mjs) in the Tests tab, paused at the start.
 * The preview pane sits beside a dock terminal, and a real one would start Claude, so the snapshot
 * gets a closed terminal in the demo worktree instead.
 */
async function openReplay(page: Page): Promise<void> {
  await page.route('**/api/snapshot', async (route) => {
    const res = await route.fetch();
    const snap = await res.json();
    const ws = snap.workspaces.find((w: { name: string }) => w.name === DEMO_REPO);
    snap.terms = ws ? [{ path: ws.path, exited: true, shells: [] }] : [];
    await route.fulfill({ response: res, json: snap });
  });
  await page.goto('/');
  await page.getByRole('tab', { name: 'Tests' }).click();
  await page.getByRole('combobox', { name: 'Replay a recorded run' }).selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Pause' }).click();
}

const testsList = (page: Page) => page.getByRole('navigation', { name: 'Tests in this run' });
const timeline = (page: Page) => page.locator('.track');
const clock = (page: Page) => page.locator('.controls .time');

test.describe('Replaying a recorded run', () => {
  test.beforeEach(async ({ page }) => openReplay(page));

  test('lists the suites and tests beside the video, in the order they first ran', async ({ page }) => {
    await expect(testsList(page).locator('.node .name')).toHaveText([
      'Billing', 'Subscription', 'explains pricing', 'takes seats', 'Invoices', 'lists past invoices',
      'Accounts', 'signs in',
    ]);
    await expect(testsList(page).getByRole('button', { name: 'Billing › Subscription › takes seats, at 0:02' })).toBeVisible();
  });

  test('hovering a mark on the timeline names the whole test path', async ({ page }) => {
    await timeline(page).getByRole('button', { name: 'Billing › Subscription › takes seats, at 0:02' }).hover();
    const tip = page.getByRole('tooltip');
    await expect(tip).toHaveText(/Billing\s*›\s*Subscription\s*›\s*takes seats\s*0:02/);
    await expect(tip.locator('.leaf')).toHaveText('takes seats');
  });

  test('clicking a mark moves the video to that test', async ({ page }) => {
    await timeline(page).getByRole('button', { name: 'Billing › Subscription › takes seats, at 0:02' }).click();
    await expect(clock(page)).toHaveText('0:02 / 0:06');
    // Both pages are up then: the second still signing in.
    await expect(page.locator('figcaption')).toHaveText([
      'Billing › Subscription › takes seats',
      'Accounts › signs in',
    ]);
  });

  test('clicking a test in the list moves the video there and marks it as running', async ({ page }) => {
    const invoices = testsList(page).getByRole('button', { name: 'Billing › Invoices › lists past invoices, at 0:04' });
    await invoices.click();
    await expect(clock(page)).toHaveText('0:04 / 0:06');
    await expect(page.locator('figcaption')).toHaveText(['Billing › Invoices › lists past invoices']);
    await expect(invoices).toHaveAttribute('aria-current', 'true');
    await expect(testsList(page).locator('[aria-current]')).toHaveCount(1);
  });

  test('clicking a suite goes to its first test', async ({ page }) => {
    await testsList(page).getByRole('button', { name: 'Suite Accounts, at 0:01' }).click();
    await expect(clock(page)).toHaveText('0:01 / 0:06');
    await expect(testsList(page).getByRole('button', { name: 'Accounts › signs in, at 0:01' })).toHaveAttribute('aria-current', 'true');
  });

  test('the tests list can be hidden, and stays hidden', async ({ page }) => {
    const toggle = page.getByRole('button', { name: 'Tests list' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await expect(testsList(page)).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');

    await openReplay(page);
    await expect(testsList(page)).toBeHidden();
    await page.getByRole('button', { name: 'Tests list' }).click();
    await expect(testsList(page)).toBeVisible();
  });
});
