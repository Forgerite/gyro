// Playwright's config, ready for when the project gets browser tests: npm install -D @playwright/test,
// then put them in e2e/. Edit this file rather than adding a playwright.config.ts or .js: Playwright
// would use that one and ignore this. (It imports nothing from Playwright, so it can be here first.)
import { ports } from './ports.mjs';

const { web } = await ports();

/** @type {import('@playwright/test').PlaywrightTestConfig} */
export default {
  testDir: './e2e',
  // Gyro's Tests tab shows the HTML report, so it's on for every run, not just CI. open: 'never'
  // because a report that opens itself keeps the command running, which stalls Claude.
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: `http://localhost:${web}` },
};
