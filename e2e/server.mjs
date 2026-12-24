// The Gyro that the e2e tests drive: the API serving the built dashboard (as `npm run serve` does), with
// its home folder and code root swapped for a throwaway fixture, so a run never touches your real
// sessions, worktrees or recordings. Playwright starts it (playwright.config.mjs) on the e2e ports.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { resolvePorts } from '../scripts/worktree-ports.mjs';
import { DEMO_REPO, PASSWORD, RECORDING, SEP } from './fixture.mjs';

const { web } = await resolvePorts();
const root = join(tmpdir(), `gyro-e2e-${web}`);
rmSync(root, { recursive: true, force: true });
const home = join(root, 'home');
const code = join(root, 'code');
const repo = join(code, DEMO_REPO);
// Claude's own folders, as any machine with Claude Code has them (empty: no sessions).
for (const d of ['projects', 'sessions']) mkdirSync(join(home, '.claude', d), { recursive: true });
mkdirSync(repo, { recursive: true });

// One project, one commit: the worktree the recording belongs to.
const git = (...args) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@localhost', ...args], { cwd: repo, stdio: 'ignore' });
git('init', '-q', '-b', 'main');
writeFileSync(join(repo, 'README.md'), '# demo\n');
git('add', '.');
git('commit', '-q', '-m', 'Start');

await writeRecording(repo, join(home, '.claude', 'gyro', 'recordings'));

process.env.USERPROFILE = home;
process.env.HOME = home;
process.env.GYRO_ROOT = code;
process.env.GYRO_STATIC = fileURLToPath(new URL('../web/dist/web/browser', import.meta.url));
// Imported only now: it opens the database in the home folder set above.
await (await import('../server/auth.mjs')).resetPassword(PASSWORD);
await import('../server/index.mjs');

/**
 * A finished recording in the layout server/recordings.mjs writes: each test's page drawn in a real
 * browser, so the player has frames to show, with the pages and timings RECORDING describes.
 */
async function writeRecording(path, dir) {
  const norm = path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const out = join(dir, createHash('sha1').update(norm).digest('hex').slice(0, 16), RECORDING.id);
  mkdirSync(out, { recursive: true });

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
  const shots = new Map();
  for (const test of RECORDING.streams.flatMap((s) => s.tests)) {
    const [name, ...suites] = test.title.split(SEP).reverse();
    await page.setContent(`<body style="font:20px system-ui;padding:32px;background:#f4f1ea">
      <p style="color:#666">${suites.reverse().join(' › ')}</p><h1>${name}</h1></body>`);
    shots.set(test.title, await page.screenshot({ type: 'jpeg', quality: 60 }));
  }
  await browser.close();

  const events = [];
  for (const s of RECORDING.streams) {
    events.push({ t: s.start, s: s.id, start: 1, title: s.tests[0].title });
    for (let t = s.start; t < s.end; t += RECORDING.frameMs) {
      const test = s.tests.findLast((x) => x.t <= t);
      events.push({ t, s: s.id, frame: shots.get(test.title), title: test.title });
    }
    events.push({ t: s.end, s: s.id, end: 1 });
  }
  events.sort((a, b) => a.t - b.t);

  const frames = [];
  const lines = [];
  const titles = new Map();
  let bytes = 0;
  for (const { frame, title, ...e } of events) {
    // Like recordings.mjs, a page's title is written only when it changes.
    if (title && titles.get(e.s) !== title) titles.set(e.s, (e.title = title));
    else delete e.title;
    if (frame) {
      Object.assign(e, { o: bytes, n: frame.length });
      frames.push(frame);
      bytes += frame.length;
    }
    lines.push(JSON.stringify(e));
  }
  writeFileSync(join(out, 'frames.bin'), Buffer.concat(frames));
  writeFileSync(join(out, 'index.jsonl'), lines.join('\n') + '\n');
  const tests = new Set(RECORDING.streams.flatMap((s) => s.tests.map((x) => x.title))).size;
  writeFileSync(join(out, 'meta.json'), JSON.stringify({ id: RECORDING.id, at: Number(RECORDING.id), ms: RECORDING.ms, frames: frames.length, bytes, tests }));
}
