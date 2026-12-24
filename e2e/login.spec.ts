import { type Page, expect, test } from '@playwright/test';
import WebSocket from 'ws';
import { resolvePorts } from '../scripts/worktree-ports.mjs';
import { PASSWORD } from './fixture.mjs';

// The other specs start signed in (see sign-in.mjs); these don't.
test.use({ storageState: { cookies: [], origins: [] } });

const heading = (page: Page) => page.getByRole('heading', { name: 'Sign in to Gyro' });
const workspaces = (page: Page) => page.getByRole('main', { name: 'Workspaces' });

async function signIn(page: Page, password = PASSWORD) {
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** Opens a WebSocket from the page: 'open' or 'closed'. */
const socket = (page: Page, path: string) => page.evaluate((p) => new Promise<string>((done) => {
  const ws = new WebSocket(`ws://${location.host}${p}`);
  ws.onopen = () => done('open');
  ws.onclose = () => done('closed');
}), path);

test.describe('Login', () => {
  test('shows only the login page until the password is right, then stays signed in', async ({ page }) => {
    const polls: string[] = [];
    page.on('request', (r) => { if (r.url().includes('/api/snapshot')) polls.push(r.url()); });
    await page.goto('/');
    await expect(heading(page)).toBeVisible();
    await expect(page.getByLabel('Password')).toBeFocused();
    await signIn(page, 'not the password');
    await expect(page.getByRole('alert')).toHaveText('Wrong password');
    expect(polls).toEqual([]);

    await signIn(page);
    await expect(workspaces(page)).toBeVisible();
    await page.reload();
    await expect(workspaces(page)).toBeVisible();
    const [cookie] = await page.context().cookies();
    expect(cookie).toMatchObject({ name: 'gyro_session', httpOnly: true, sameSite: 'Strict' });
  });

  test('refuses the API and its WebSockets on the dashboard\'s port without a login', async ({ page, request }) => {
    for (const path of ['/api/snapshot', '/api/health', '/api/ports?path=/', '/api/recordings?path=/']) {
      expect((await request.get(path)).status(), path).toBe(401);
    }
    expect((await request.post('/api/terms', { data: { action: 'start', path: '/' } })).status()).toBe(401);
    await page.goto('/');
    expect(await socket(page, '/api/live?path=/')).toBe('closed');
  });

  test('signing out ends the session itself, not just the cookie, and its open sockets', async ({ page, request }) => {
    await page.goto('/');
    await signIn(page);
    await expect(workspaces(page)).toBeVisible();
    const [{ name, value }] = await page.context().cookies();
    const headers = { cookie: `${name}=${value}` };
    expect((await request.get('/api/snapshot', { headers })).status()).toBe(200);

    // A second tab with a socket open, as a terminal would have.
    const other = await page.context().newPage();
    await other.goto('/');
    await expect(workspaces(other)).toBeVisible();
    const closed = other.waitForEvent('websocket').then((ws) => ws.waitForEvent('close'));
    expect(await socket(other, '/api/live?path=/')).toBe('open');

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(heading(page)).toBeVisible();
    await closed;
    await expect(heading(other)).toBeVisible(); // its next poll finds the login gone
    expect((await request.get('/api/snapshot', { headers })).status()).toBe(401);
  });

  test('trusts direct local calls to the API port, but none a proxy passed on', async ({ request }) => {
    const { e2eApi } = await resolvePorts();
    const url = `http://127.0.0.1:${e2eApi}/api/snapshot`;
    expect((await request.get(url)).status()).toBe(200);
    expect((await request.get(url, { headers: { 'x-forwarded-for': '203.0.113.9' } })).status()).toBe(401);
    expect((await request.get(url, { headers: { host: 'gyro.example.com' } })).status()).toBe(401);
  });

  test('makes repeated guesses wait, by the address the proxy saw', async ({ request }) => {
    const guess = (seen: string, password = 'a wrong password') =>
      request.post('/api/auth/login', { data: { password }, headers: { 'x-forwarded-for': `${Math.random()}, ${seen}` } });
    const burst = await Promise.all(Array.from({ length: 8 }, () => guess('203.0.113.7')));
    expect(burst.filter((r) => r.status() === 403).length).toBeLessThanOrEqual(6);
    const limited = await guess('203.0.113.7', PASSWORD);
    expect(limited.status()).toBe(429);
    expect(Number(limited.headers()['retry-after'])).toBeGreaterThan(0);
    expect((await guess('203.0.113.8', PASSWORD)).status()).toBe(200);
  });

  test('works at any address, but only for pages opened on it', async ({ request, baseURL }) => {
    const { e2eApi } = await resolvePorts();
    const login = (headers: Record<string, string>, base = '') => request.post(`${base}/api/auth/login`, { data: { password: PASSWORD }, headers });
    const ok = await login({ host: '203.0.113.20', origin: 'http://203.0.113.20' });
    expect(ok.status()).toBe(200);
    expect((await login({ host: '198.51.100.4:8443', origin: 'https://198.51.100.4:8443' })).status()).toBe(200);
    expect((await login({ 'x-forwarded-host': 'home.example', origin: 'https://home.example' })).status()).toBe(200);
    expect((await login({ host: '203.0.113.20', origin: 'http://203.0.113.21' })).status()).toBe(403);
    expect((await login({ origin: 'null' })).status()).toBe(403);
    // Playwright reports live on the API port: their own origin gets nothing.
    const api = `http://127.0.0.1:${e2eApi}`;
    expect((await login({ origin: api }, api)).status()).toBe(403);

    const cookie = ok.headers()['set-cookie'].split(';')[0];
    const open = (origin: string) => new Promise<boolean>((done) => {
      const ws = new WebSocket(`${baseURL!.replace('http', 'ws')}/api/live?path=/`, { headers: { host: '203.0.113.20', origin, cookie } });
      ws.on('open', () => (ws.close(), done(true)));
      ws.on('error', () => done(false));
    });
    expect(await open('http://203.0.113.20')).toBe(true);
    expect(await open('http://evil.example')).toBe(false);
  });

  test('refuses a login from another site, and marks the cookie Secure behind https', async ({ request }) => {
    const login = (headers: Record<string, string>) => request.post('/api/auth/login', { data: { password: PASSWORD }, headers });
    expect((await login({ origin: 'https://evil.example' })).status()).toBe(403);
    expect((await login({ 'x-forwarded-proto': 'https' })).headers()['set-cookie']).toContain('; Secure');
  });
});
