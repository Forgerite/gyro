import { expect, test } from '@playwright/test';
import { everythingPending, openPlan, review, rows, run } from './work-plan';

/**
 * The integration review after a rebase: when it asks questions the run waits, the questions show
 * under the track, and the answers (or a stop) go back to the server. The test plays the server.
 */

const asked = review({
  summary: 'main renamed loadConfig to readConfig; this branch adds two calls to it.',
  fixes: [{ what: 'Call readConfig in server/boot.mjs', files: ['server/boot.mjs'] }],
  questions: [
    { id: 'q1', question: 'main dropped the legacy cache. Port the branch\'s cache warmup or drop it?', context: 'server/cache.mjs was deleted on main.', options: ['Drop the warmup', 'Port it to the new store'] },
    { id: 'q2', question: 'Keep the old flag name as an alias?', context: '', options: [] },
  ],
});
const waitingRun = run('ship', [
  { key: 'commit', status: 'done' },
  { key: 'sync', status: 'waiting', detail: 'rebased 2 commits onto main; Claude has 2 questions for you' },
], { review: asked });

test.describe('Questions after a rebase', () => {
  test('a waiting run shows its questions, holds Ship it, and sends the answers', async ({ page }) => {
    const { track, fake } = await openPlan(page, everythingPending, { run: waitingRun });
    const panel = page.getByRole('region', { name: 'Questions about the rebase' });
    await expect(panel).toContainText('main renamed loadConfig to readConfig');
    await expect(panel).toContainText('Call readConfig in server/boot.mjs');
    await expect.poll(async () => (await rows(track)).slice(0, 2)).toEqual([['Commit', 'done'], ['Rebase', 'your call']]);
    await expect(page.getByRole('button', { name: 'Waiting on you', exact: true })).toBeDisabled();

    // Nothing typed yet: the run would leave every call to Claude.
    await expect(panel.getByRole('button', { name: 'Let Claude decide' })).toBeEnabled();
    await panel.getByRole('button', { name: 'Port it to the new store' }).click();
    await expect(panel.getByRole('button', { name: 'Port it to the new store' })).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.getByRole('textbox', { name: /Port the branch's cache warmup/ })).toHaveValue('Port it to the new store');
    await panel.getByRole('textbox', { name: /Keep the old flag name/ }).fill('yes, for one release');
    await panel.getByRole('button', { name: 'Send answers' }).click();
    await expect.poll(() => fake.posts).toEqual([{
      to: 'answer',
      body: { path: fake.path, answers: [{ id: 'q1', answer: 'Port it to the new store' }, { id: 'q2', answer: 'yes, for one release' }] },
    }]);

    // The run goes on: the form goes away while Claude acts on the answers.
    fake.run = run('ship', [{ key: 'commit', status: 'done' }, { key: 'sync', status: 'running' }], { review: asked });
    await expect(panel).toHaveCount(0);

    // Done: what the review found, fixed and decided stays until dismissed.
    fake.run = run('ship', [{ key: 'commit', status: 'done' }, { key: 'sync', status: 'done' }, { key: 'push', status: 'running' }], {
      review: review({
        summary: asked.summary,
        fixes: [...asked.fixes, { what: 'Port the warmup to the new store', files: ['server/store.mjs'] }],
        concerns: ['Could not run the type-check'],
        decided: [{ question: asked.questions[0].question, answer: 'Port it to the new store' }],
        commit: { short: 'abc1234', subject: 'Adapt to readConfig', files: ['server/boot.mjs', 'server/store.mjs'] },
      }),
    });
    await expect(page.getByRole('region', { name: 'Integration review' })).toHaveCount(0); // still running
    fake.run = { ...fake.run, status: 'done', finishedAt: 2 };
    const done = page.getByRole('region', { name: 'Integration review' });
    await expect(done).toContainText('Fixed, in abc1234');
    await expect(done).toContainText('Could not run the type-check');
    await expect(done).toContainText('Port it to the new store');
    await done.getByRole('button', { name: 'dismiss' }).click();
    await expect(done).toHaveCount(0);
  });

  test('Stop ends the waiting run instead of answering', async ({ page }) => {
    const { fake } = await openPlan(page, everythingPending, { run: waitingRun });
    const panel = page.getByRole('region', { name: 'Questions about the rebase' });
    await panel.getByRole('button', { name: 'Stop' }).click();
    await expect.poll(() => fake.posts).toEqual([{ to: 'stop', body: { path: fake.path } }]);

    fake.run = run('ship', [{ key: 'commit', status: 'done' }, { key: 'sync', status: 'failed', detail: 'Stopped at Claude\'s questions.' }],
      { review: { ...asked, waiting: false, stopped: true } });
    await expect(page.getByRole('alert')).toContainText('Rebase stopped: Stopped at Claude\'s questions.');
  });
});
