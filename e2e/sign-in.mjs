import { request } from '@playwright/test';
import { PASSWORD } from './fixture.mjs';

/** Playwright's globalSetup, run once the e2e Gyro is up. */
export default async function signIn(config) {
  const { baseURL, storageState } = config.projects[0].use;
  const ctx = await request.newContext({ baseURL });
  const res = await ctx.post('/api/auth/login', { data: { password: PASSWORD } });
  if (!res.ok()) throw new Error(`Couldn't sign in to the e2e Gyro: ${res.status()} ${await res.text()}`);
  await ctx.storageState({ path: storageState });
  await ctx.dispose();
}
