# Gyro

`npm run dev` runs the API (`server/`) and the Angular dashboard (`web/`) together, restarting the API whenever a file under `server/` changes.

`npm run serve` is for the dashboard you work in: the embedded terminals live inside the API process, so every restart kills all running sessions. It doesn't restart on changes, and it doesn't run `ng serve` (about 1 GB): it builds `web/` once and the API serves `web/dist` on the dashboard's port itself (`GYRO_STATIC`, `server/static.mjs`). To pick up dashboard changes without killing terminals, run `npm run build --prefix web` and reload the page.

## Sessions

A Gyro session is a row in `work_sessions` (`server/work.mjs`) that Gyro created (`origin = 'wizard'`) and that is still `active`. Git worktrees and Claude conversations are properties of a session, never the definition of one: `withGyroSessions` in `server/index.mjs` builds each project's session list from those rows, attaching the scanned worktree at the row's path (shown as removed when its folder is gone) and the conversations linked by id.

- Rows with `origin = 'backfill'` are made automatically for worktrees created outside Gyro, so Ship and Land work there; they don't count as sessions.
- Every claude Gyro starts (`startTerm` in `server/pty.mjs`) gets Gyro's brief (`server/brief.mjs`) through `--append-system-prompt`, new or resumed: where it is, what Gyro runs beside it, and what the user does through Gyro (git, Ship it, Land it, PRs, the board) so it doesn't. Keep it in step when those change; it shares claude's command line with the first message, so keep it short.
- Worktrees with no Gyro session, and loose Claude sessions, are listed under each card's collapsed **External** section. The main checkout keeps its own row (the Main toggle), since every session forks from it.

## Login

One owner, one password (`server/auth.mjs`): anyone signed in can run commands as the user Gyro runs as. The password (scrypt) and sessions (30 days, stored hashed) are in `gyro.db`.

- With no password set, Gyro prints a setup code at start, and the dashboard asks for it. `npm run password` sets or changes the password and signs every browser out.
- **Dashboard port: always needs a login**, for the API and its WebSockets alike. **API port: direct calls from this machine don't**, since port scripts and Claude's shells use it; a request with a proxy's headers (`X-Forwarded-For` and so on) or another `Host` does. `ng serve` sets those headers (`xfwd` in `web/proxy.conf.mjs`), so `npm run dev` asks for a login too.
- The gate is one check in `server/index.mjs`, above every other `/api/` route and in `socketOk` for WebSockets. Put new routes below it; pass `socketOk` to new sockets.
- Signed out, `web/src/main.ts` starts `Login` instead of `App`. A 401 with `login: true` reloads the page, which lands there.

On a server, run `npm run serve` behind a reverse proxy that does TLS:

- Point the proxy at the **dashboard port, never the API port**: a proxy that adds no headers would look like a local call there, and let everyone in.
- Have it pass the browser's `Host` (or `X-Forwarded-Host`). Logins and terminals are refused when it doesn't match the page's own address; the address itself isn't configured anywhere, so it can change freely.
- Have it pass WebSocket upgrades, `X-Forwarded-Proto` (marks the cookie `Secure`) and `X-Forwarded-For` (guesses are limited per address).
- Playwright reports and the preview pane still use the server's own `127.0.0.1`/`localhost` URLs, so from another machine they need those ports forwarded (`ssh -L`).

## Idle cost

Gyro is left open all day, so polling has to stay cheap. On Windows every git launch costs about 20 ms of CPU plus a Defender scan.

- The dashboard polls `/api/snapshot` every 3 s, and every 30 s while its tab is hidden.
- The scanner (`server/scanner.mjs`) re-runs git status every 15 s only for hot worktrees (a live or recent session or commit, or one being viewed), and every 5 min for the rest. Commits, checkouts and staging show at once anyway, through the mtimes of the worktree's `logs/HEAD`, `HEAD` and `index`. Uncommitted changes alone don't make a worktree hot.
- Snapshots carry the last exchange only for each worktree's top session; the rest are marked `textOmitted` and fetched from `/api/session/text` when opened.

## Tests

`npm run e2e` runs the Playwright tests in `e2e/` (`playwright.config.mjs`). They drive their own Gyro, which `e2e/server.mjs` starts on the e2e ports: it builds `web/` first, then runs the API on a throwaway home folder and code root in the temp folder, seeded from `e2e/fixture.mjs`, so a run never sees your real sessions and can share a machine with `npm run dev`.

- Tests start signed in: `e2e/sign-in.mjs` logs in once with the fixture's password.
- The preview pane only opens beside a dock terminal, and a real one would start Claude, so tests that need it add a closed terminal to `/api/snapshot` with `page.route`.
- Run from a Gyro terminal, the run is streamed live and recorded for this worktree's Tests tab, like any project's.

## Ports

Every port comes from `scripts/worktree-ports.mjs`, so several worktrees can run Gyro at once. It takes a block base from, in order: `GYRO_PORT_BASE` in the environment (Gyro sets it, with `GYRO_PORT_COUNT` = 100 and `GYRO_PORT_SLOT`, for everything it starts; the dev server also gets `PORT` = base), then a running Gyro (`GET http://127.0.0.1:4317/api/ports?path=<git toplevel>`, 1.5 s timeout), then the old fixed ports.

| Offset | Service | Fallback |
| --- | --- | --- |
| 0 | Angular dev server (`ng serve`, what `npm run dev` serves) | 4200 |
| 1 | API (`server/index.mjs`) | 4317 |
| 50 | e2e Gyro's dashboard (`e2e/server.mjs`) | 4250 |
| 51 | e2e Gyro's API | 4251 |
| 52–99 | reserved for test/e2e services | |

- Node code imports `resolvePorts()` from `scripts/worktree-ports.mjs`; anything else runs `node scripts/worktree-ports.mjs` (JSON) or `--env` (`GYRO_WEB_PORT=…` lines).
- `scripts/dev.mjs` resolves once, passes `--port` to `ng serve` and `GYRO_API_PORT` to `web/proxy.conf.mjs`.
- `GYRO_PORT` still overrides the API port explicitly.
- Gyro was called ccdb. It still sets the old `CCDB_PORT_*` names next to the `GYRO_` ones, for projects converted before the rename.
- Never hardcode a port; add the service to `OFFSETS` and `FALLBACK` instead.
