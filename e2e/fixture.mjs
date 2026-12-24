// What the e2e Gyro (server.mjs) is seeded with, shared with the tests that check it.

/** The e2e Gyro's password. */
export const PASSWORD = 'e2e only password';

/** The one project in the fixture's code root. */
export const DEMO_REPO = 'demo';

/** How the live hook (server/pw-live-hook.cjs) joins a test's title path. */
export const SEP = ' › ';

/**
 * A recorded run of two pages: one running three tests in a row, the other one test alongside them.
 * Times are ms into the run.
 */
export const RECORDING = {
  id: '1796000000000',
  ms: 6000,
  frameMs: 250,
  streams: [
    {
      id: 'p1',
      start: 0,
      end: 6000,
      tests: [
        { t: 0, title: `Billing${SEP}Subscription${SEP}explains pricing` },
        { t: 2000, title: `Billing${SEP}Subscription${SEP}takes seats` },
        { t: 4000, title: `Billing${SEP}Invoices${SEP}lists past invoices` },
      ],
    },
    {
      id: 'p2',
      start: 1000,
      end: 3000,
      tests: [{ t: 1000, title: `Accounts${SEP}signs in` }],
    },
  ],
};
