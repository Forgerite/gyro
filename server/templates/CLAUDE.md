# {{name}}

## Ports

This is a Gyro project: any number of its worktrees can run side by side. Every service gets its port from `ports.mjs`; never hardcode one.

- Gyro leases each worktree a block of 100 ports and sets `GYRO_PORT_BASE`, `GYRO_PORT_COUNT` and `GYRO_PORT_SLOT` for everything it starts there. The dev server also gets `PORT` (= `GYRO_PORT_BASE`).
- `ports.mjs` uses `GYRO_PORT_BASE`, else asks a running Gyro (`GET http://127.0.0.1:4317/api/ports?path=<worktree>`), else falls back to fixed ports for CI.
- A new service gets an entry in `OFFSETS` and `FALLBACK`: offset 0 is the main app (the dev server; Gyro's preview shows it), 1–49 other dev services, 50–99 test and e2e services.
- Dev servers must listen on their port exactly (Vite: `strictPort: true`), not drift to the next free one.
- `node ports.mjs` prints this worktree's ports; `node ports.mjs --env` prints them as `NAME_PORT=…` lines for `.env` files and docker compose.

| Service | Offset | Fallback |
|---|---|---|
| web (main app) | 0 | 3000 |

## Tests

Browser tests use Playwright, set up in `playwright.config.mjs`. Edit that file; don't add a `playwright.config.ts` or `.js` beside it, which Playwright would use instead.

- Gyro's Tests tab shows Playwright's HTML report, so keep `reporter: [['list'], ['html', { open: 'never' }]]` for every run, not just in CI. `open: 'never'` matters: a report that opens itself keeps the command running.
- Don't pass `--reporter` on the command line or in a script: it replaces the config's reporters, so no report is written.
- Keep `playwright-report/` and `test-results/` out of git.
