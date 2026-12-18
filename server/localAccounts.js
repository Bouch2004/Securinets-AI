/*
 * Accounts kept by this server itself (AUTH_MODE=local), for testing before the CTF platform is
 * connected. Passwords are stored only as scrypt hashes, in ACCOUNTS_FILE (git-ignored).
 * Manage them with the admin tool: add-account, remove-account, list-accounts.
 *
 * Their player ids start at 900001, so they can never collide with real CTF platform ids.
 */
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from './config.js';

const FIRST_ID = 900001;
const DUMMY = { salt: 'b'.repeat(32), hash: 'c'.repeat(128) };

function load() {
  if (!existsSync(config.accountsFile)) return [];
  try {
    const list = JSON.parse(readFileSync(config.accountsFile, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function save(list) {
  mkdirSync(dirname(config.accountsFile), { recursive: true });
  const tmp = `${config.accountsFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(list, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, config.accountsFile);
}

const hashOf = (password, salt) => scryptSync(password, Buffer.from(salt, 'hex'), 64).toString('hex');

/** Same shape as verifyCtfdLogin: the player, or null. */
export async function verifyLocalLogin(username, password) {
  const account = load().find((a) => a.name.toLowerCase() === username.toLowerCase());
  const { salt, hash } = account || DUMMY; // hash even for unknown users, so timing doesn't tell
  const ok = timingSafeEqual(Buffer.from(hashOf(password, salt), 'hex'), Buffer.from(hash, 'hex'));
  if (!account || !ok) return null;
  return { id: account.id, name: account.name, teamId: null, teamName: account.team || null };
}

/** Creates an account with a random password and returns { account, password } (shown once). */
export function addAccount(name, team) {
  const list = load();
  if (!/^[A-Za-z0-9_.-]{2,32}$/.test(name)) throw new Error('Use 2–32 letters, digits, dots, dashes or underscores.');
  if (list.some((a) => a.name.toLowerCase() === name.toLowerCase())) throw new Error(`${name} already exists.`);
  const password = randomBytes(12).toString('base64url');
  const salt = randomBytes(16).toString('hex');
  const account = {
    id: Math.max(FIRST_ID - 1, ...list.map((a) => a.id)) + 1,
    name,
    team: team || null,
    salt,
    hash: hashOf(password, salt),
    createdAt: new Date().toISOString(),
  };
  save([...list, account]);
  return { account, password };
}

export function removeAccount(name) {
  const list = load();
  const account = list.find((a) => a.name.toLowerCase() === name.toLowerCase());
  if (!account) return null;
  save(list.filter((a) => a !== account));
  return account;
}

export function listAccounts() {
  return load().map(({ id, name, team, createdAt }) => ({ id, name, team, createdAt }));
}
