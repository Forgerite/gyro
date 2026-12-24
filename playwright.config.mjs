// Gyro's browser tests (e2e/). They drive their own Gyro on this worktree's e2e ports (offsets 50–51 in
// scripts/worktree-ports.mjs), started by e2e/server.mjs on a throwaway home folder and code root, so
// they run alongside `npm run dev` and never see your real sessions. `npm run e2e` runs them.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolvePorts } from './scripts/worktree-ports.mjs';

const { e2eWeb, e2eApi } = await resolvePorts();

/** @type {import('@playwright/test').PlaywrightTestConfig} */
export default {
  testDir: './e2e',
  // Signs in once and saves the cookie, which every test starts with.
  globalSetup: './e2e/sign-in.mjs',
  // Gyro's Tests tab shows the HTML report, so it's on for every run, not just CI. open: 'never'
  // because a report that opens itself keeps the command running, which stalls Claude.
  reporter: [['list'], ['html', { open: 'never' }]],
  // 127.0.0.1, not localhost: the dashboard port listens on IPv4 only.
  use: { baseURL: `http://127.0.0.1:${e2eWeb}`, storageState: join(tmpdir(), `gyro-e2e-${e2eWeb}-login.json`) },
  webServer: {
    // The dashboard is built first, so the tests see this worktree's code as it is now.
    command: 'npm run build --prefix web && node e2e/server.mjs',
    url: `http://127.0.0.1:${e2eApi}/api/snapshot`,
    timeout: 180_000,
    reuseExistingServer: false,
    env: {
      // The e2e Gyro's block starts at the e2e web port, so its web and API land on e2eWeb and e2eApi.
      GYRO_PORT_BASE: String(e2eWeb),
      // Set outright, so ones inherited from a Gyro terminal can't point it at the dev ports.
      GYRO_PORT: String(e2eApi),
      // Run from a Gyro terminal, the server would otherwise stream its own fixture browser as a test run.
      GYRO_LIVE_URL: '',
    },
  },
};
