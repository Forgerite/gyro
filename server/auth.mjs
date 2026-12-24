// The login: one owner, one password. Whoever gets in can run commands as the user Gyro runs as, so
// everything that arrives on the dashboard's port needs a session. Direct calls to the API port from this
// machine don't (worktree port scripts, Claude's shells); a request a proxy passed on never counts as one.
import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { db } from './db.mjs';
import { viaDashboard } from './static.mjs';

db.exec(`
  CREATE TABLE IF NOT EXISTS auth_password (
    id INTEGER PRIMARY KEY CHECK (id = 1),  -- one owner, one row
    salt BLOB NOT NULL,
    hash BLOB NOT NULL,
    set_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash TEXT PRIMARY KEY,            -- sha256 of the cookie, so the database alone can't sign anyone in
    expires_at INTEGER NOT NULL
  );
`);
const q = {
  password: db.prepare('SELECT salt, hash FROM auth_password WHERE id = 1'),
  create: db.prepare('INSERT OR IGNORE INTO auth_password (id, salt, hash, set_at) VALUES (1, ?, ?, ?)'),
  replace: db.prepare('INSERT OR REPLACE INTO auth_password (id, salt, hash, set_at) VALUES (1, ?, ?, ?)'),
  session: db.prepare('SELECT 1 FROM auth_sessions WHERE token_hash = ? AND expires_at > ?'),
  addSession: db.prepare('INSERT INTO auth_sessions (token_hash, expires_at) VALUES (?, ?)'),
  dropSession: db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?'),
  dropExpired: db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?'),
  dropAll: db.prepare('DELETE FROM auth_sessions'),
};

const COOKIE = 'gyro_session';
const SESSION_MS = 30 * 86_400_000;
export const MIN_PASSWORD = 12;
const MAX_PASSWORD = 1024;

const fail = (status, message, extra) => Object.assign(new Error(message), { status, ...extra });

// ---------- password ----------

const scryptAsync = promisify(scrypt);
const derive = (password, salt) => scryptAsync(password.normalize('NFKC'), salt, 32, { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });

export const hasPassword = () => !!q.password.get();

function checkNew(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw fail(400, `Use at least ${MIN_PASSWORD} characters`);
  if (password.length > MAX_PASSWORD) throw fail(400, 'That password is too long');
}

/** Set or change the password, signing every browser out (scripts/password.mjs). */
export async function resetPassword(password) {
  checkNew(password);
  const salt = randomBytes(16);
  const hash = await derive(password, salt);
  q.replace.run(salt, hash, Date.now());
  q.dropAll.run();
}

/** Each check costs 64 MB and a slice of CPU, so they run one at a time however many arrive. */
let checking = Promise.resolve();
function passwordOk(password) {
  const run = checking.then(async () => {
    const row = q.password.get();
    if (!row || typeof password !== 'string' || password.length > MAX_PASSWORD) return false;
    return timingSafeEqual(await derive(password, row.salt), row.hash);
  });
  checking = run.catch(() => {});
  return run;
}

// ---------- first run ----------

/** Shown only in Gyro's own output, so the first stranger to find a new server can't claim it. */
let code = null;
function setupCode() {
  // No 0/O or 1/I/L: it's read off a terminal and typed.
  const letters = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  const part = () => Array.from({ length: 5 }, () => letters[randomInt(letters.length)]).join('');
  return (code ??= `${part()}-${part()}`);
}

/** Say how to set the password, while there is none. */
export function announceSetup() {
  if (!hasPassword()) console.log(`Gyro has no password yet. Open the dashboard and enter this setup code: ${setupCode()}\n(or run \`npm run password\` on this machine)`);
}

const digest = (s) => createHash('sha256').update(s).digest();
const codeOk = (given) => typeof given === 'string' && timingSafeEqual(digest(given.trim().toUpperCase()), digest(setupCode()));

// ---------- guessing ----------

const FREE_TRIES = 5;
const MAX_WAIT_MS = 15 * 60_000;
const FORGET_MS = 60 * 60_000;
const MAX_CLIENTS = 10_000;
/** client address -> { n: failures, at: the last one } */
const tries = new Map();

/** The proxy adds the address it saw to the end of X-Forwarded-For; whatever comes before is the client's say-so. */
const clientOf = (req) => String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1).trim() || req.socket.remoteAddress || '';

/** Counts the attempt before it's checked, so a burst sent at once can't all slip under the limit. */
function countTry(req) {
  const client = clientOf(req);
  const now = Date.now();
  let t = tries.get(client);
  if (t && now - t.at > FORGET_MS) t = undefined;
  const wait = t && t.n >= FREE_TRIES ? t.at + Math.min(1000 * 2 ** (t.n - FREE_TRIES), MAX_WAIT_MS) - now : 0;
  if (wait > 0) {
    const retryAfter = Math.ceil(wait / 1000);
    throw fail(429, `Too many attempts. Try again in ${retryAfter < 60 ? `${retryAfter} s` : `${Math.ceil(retryAfter / 60)} min`}`, { retryAfter });
  }
  tries.delete(client); // back in at the end, so the Map's order is oldest first
  tries.set(client, { n: (t?.n ?? 0) + 1, at: now });
  if (tries.size > MAX_CLIENTS) tries.delete(tries.keys().next().value);
  return () => tries.delete(client);
}

// ---------- sessions ----------

const hashOf = (token) => createHash('sha256').update(token).digest('hex');

function tokenHash(req) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return hashOf(part.slice(i + 1).trim());
  }
  return null;
}

const live = (hash) => !!hash && !!q.session.get(hash, Date.now());

function cookie(req, value, seconds) {
  // The proxy in front does the TLS, so only it knows whether the browser came over https.
  const secure = /^https\b/.test(String(req.headers['x-forwarded-proto'] ?? '')) ? '; Secure' : '';
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${secure}`;
}

function signIn(req) {
  q.dropExpired.run(Date.now());
  const token = randomBytes(32).toString('base64url');
  q.addSession.run(hashOf(token), Date.now() + SESSION_MS);
  return cookie(req, token, SESSION_MS / 1000);
}

// ---------- the gate ----------

const PROXY_HEADERS = ['forwarded', 'via', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip'];
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/**
 * A direct call from this machine to the API port, which listens on 127.0.0.1 only. The Host check keeps
 * out a website whose name was pointed at 127.0.0.1 (DNS rebinding).
 */
const isLocal = (req) => !viaDashboard(req) && LOCAL_HOST.test(req.headers.host ?? '') && !PROXY_HEADERS.some((h) => h in req.headers);

export const allowed = (req) => isLocal(req) || live(tokenHash(req));

/**
 * /api/auth*: whether this browser is signed in, and signing in and out. Returns { body, cookie? }, or
 * null for any other URL. The caller has checked the Origin of POSTs.
 */
export async function authRoute(req, readBody) {
  if (req.method === 'GET' && req.url === '/api/auth') {
    return { body: { state: allowed(req) ? 'in' : hasPassword() ? 'login' : 'setup', minPassword: MIN_PASSWORD } };
  }
  if (req.method !== 'POST') return null;
  if (req.url === '/api/auth/login') {
    const { password } = await readBody();
    if (!hasPassword()) throw fail(409, 'No password is set yet');
    const passed = countTry(req);
    if (!(await passwordOk(password))) throw fail(403, 'Wrong password');
    passed();
    return { body: { ok: true }, cookie: signIn(req) };
  }
  if (req.url === '/api/auth/setup') {
    const { code: given, password } = await readBody();
    if (hasPassword()) throw fail(409, 'A password is already set. Reload to sign in');
    const passed = countTry(req);
    if (!codeOk(given)) throw fail(403, 'Wrong setup code. It is in the output of the running Gyro');
    passed();
    checkNew(password);
    const salt = randomBytes(16);
    // Of two setups at once only the first counts.
    if (!q.create.run(salt, await derive(password, salt), Date.now()).changes) throw fail(409, 'A password is already set. Reload to sign in');
    return { body: { ok: true }, cookie: signIn(req) };
  }
  if (req.url === '/api/auth/logout') {
    const hash = tokenHash(req);
    if (hash) q.dropSession.run(hash);
    closeSignedOut();
    return { body: { ok: true }, cookie: cookie(req, '', 0) };
  }
  return null;
}

// ---------- WebSockets ----------

/** Open sockets that rely on a session: a terminal left open must not outlive the login. */
const sockets = new Map();

export function trackSocket(req, socket) {
  if (isLocal(req) || socket.destroyed) return;
  sockets.set(socket, tokenHash(req));
  socket.once('close', () => sockets.delete(socket));
}

function closeSignedOut() {
  for (const [socket, hash] of sockets) if (!live(hash)) socket.destroy();
}
// For sessions that expire, or that `npm run password` (another process) ended.
setInterval(closeSignedOut, 30_000).unref();
