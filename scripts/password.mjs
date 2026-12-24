// `npm run password`: set or change the dashboard's password, on the machine Gyro runs on. Signs every
// browser out. A running Gyro picks it up at once. Also reads it from a pipe.
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { MIN_PASSWORD, resetPassword } from '../server/auth.mjs';

const tty = process.stdin.isTTY;
// readline echoes what's typed to its output; this one drops it.
const silent = new Writable({ write: (_chunk, _enc, done) => done() });
const rl = createInterface({ input: process.stdin, output: silent, terminal: !!tty });
rl.on('SIGINT', () => process.exit(130));
const lines = rl[Symbol.asyncIterator]();

async function ask(prompt) {
  if (tty) process.stdout.write(prompt);
  const { value } = await lines.next();
  if (tty) process.stdout.write('\n');
  return value ?? '';
}

try {
  const password = await ask(`New Gyro password (at least ${MIN_PASSWORD} characters): `);
  if (tty && (await ask('Again: ')) !== password) throw new Error("The two don't match; nothing changed");
  await resetPassword(password);
  console.log('Password set. Every browser has been signed out.');
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
rl.close();
