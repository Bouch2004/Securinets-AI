#!/usr/bin/env node
// Admin tool, run on the server over SSH (there is deliberately no admin web page to attack).
//
//   node server/admin.js usage                       every player, prompts used, last login
//   node server/admin.js player <ctfd-id>            one player's details
//   node server/admin.js set-quota <ctfd-id> <n>     give one player a different limit
//   node server/admin.js set-quota all <n>           ...or everyone who has signed in
//   node server/admin.js reset-quota <ctfd-id|all>   set used prompts back to 0
//   node server/admin.js revoke <ctfd-id>            sign them out everywhere now
//   node server/admin.js disable <ctfd-id>           revoke and block future sign-ins
//   node server/admin.js enable <ctfd-id>
//   node server/admin.js export [file.jsonl]         every conversation, for disputes
//   node server/admin.js audit [n]                   the last n audit events (default 50)
//   node server/admin.js delete-player <id>          remove a player and all their chats
//   node server/admin.js keys                        each Gemini key (by number) and how many players use it
//   node server/admin.js move-key <ctfd-id|all>      give a player (or everyone) a fresh key on their next prompt
//
// Test accounts (AUTH_MODE=local only):
//   node server/admin.js add-account <name> [team]   prints a random password once
//   node server/admin.js remove-account <name|all>   deletes the account, its player and its chats
//   node server/admin.js list-accounts
import { writeFileSync } from 'node:fs';
import { db, audit } from './db.js';
import { config } from './config.js';
import { addAccount, removeAccount, listAccounts } from './localAccounts.js';
import { keyTable } from './keys.js';

const [cmd, a, b] = process.argv.slice(2);
const id = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n)) fail(`not a CTFd user id: ${v}`);
  return n;
};
function fail(msg) { console.error(msg); process.exit(1); }
function need(row, who) { if (!row) fail(`no player with id ${who} has signed in yet`); return row; }
const when = (t) => (t ? new Date(t).toISOString().replace('T', ' ').slice(0, 19) : '-');

switch (cmd) {
  case 'usage': {
    const rows = db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM sessions s WHERE s.player_id = p.id AND s.expires_at > ?) AS sessions
      FROM players p ORDER BY p.used DESC, p.name`).all(Date.now());
    console.table(rows.map((p) => ({
      id: p.id, name: p.name, team: p.team_name || '', used: p.used, limit: p.quota ?? config.quota,
      sessions: p.sessions, disabled: p.disabled ? 'yes' : '', last_login: when(p.last_login_at),
    })));
    break;
  }
  case 'player': {
    const p = need(db.prepare('SELECT * FROM players WHERE id = ?').get(id(a)), a);
    const convs = db.prepare('SELECT COUNT(*) AS n FROM conversations WHERE player_id = ?').get(p.id).n;
    console.log({ ...p, limit: p.quota ?? config.quota, conversations: convs, last_login_at: when(p.last_login_at) });
    break;
  }
  case 'set-quota': {
    const n = id(b);
    if (a === 'all') {
      db.prepare('UPDATE players SET quota = ?').run(n);
      console.log(`Every player who has signed in now has a limit of ${n}. Players who sign in later get QUOTA (${config.quota}): change it in the environment and restart to match.`);
    } else {
      need(db.prepare('SELECT id FROM players WHERE id = ?').get(id(a)), a);
      db.prepare('UPDATE players SET quota = ? WHERE id = ?').run(n, id(a));
      console.log(`Player ${a} now has a limit of ${n}.`);
    }
    audit(null, 'admin_set_quota', { who: a, n });
    break;
  }
  case 'reset-quota': {
    if (a === 'all') db.prepare('UPDATE players SET used = 0, cooldown_until = 0').run();
    else db.prepare('UPDATE players SET used = 0, cooldown_until = 0 WHERE id = ?').run(id(a));
    audit(null, 'admin_reset_quota', { who: a });
    console.log('Done.');
    break;
  }
  case 'revoke': {
    const r = db.prepare('DELETE FROM sessions WHERE player_id = ?').run(id(a));
    audit(id(a), 'admin_revoke');
    console.log(`Ended ${r.changes} session(s).`);
    break;
  }
  case 'disable':
  case 'enable': {
    need(db.prepare('SELECT id FROM players WHERE id = ?').get(id(a)), a);
    db.prepare('UPDATE players SET disabled = ? WHERE id = ?').run(cmd === 'disable' ? 1 : 0, id(a));
    if (cmd === 'disable') db.prepare('DELETE FROM sessions WHERE player_id = ?').run(id(a));
    audit(id(a), `admin_${cmd}`);
    console.log(`Player ${a} ${cmd}d.`);
    break;
  }
  case 'export': {
    const file = a || `securinets-ai-export-${Date.now()}.jsonl`;
    const convs = db.prepare(`SELECT c.*, p.name AS player_name, p.team_name FROM conversations c JOIN players p ON p.id = c.player_id ORDER BY c.created_at`).all();
    const msgs = db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid');
    writeFileSync(file, convs.map((c) => JSON.stringify({ ...c, messages: msgs.all(c.id) })).join('\n') + '\n', { mode: 0o600 });
    console.log(`Wrote ${convs.length} conversations to ${file}`);
    break;
  }
  case 'audit': {
    const rows = db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(Number(a) || 50);
    console.table(rows.reverse().map((r) => ({ at: when(r.at), player: r.player_id ?? '', event: r.event, detail: r.detail ?? '' })));
    break;
  }
  case 'delete-player': {
    const r = db.prepare('DELETE FROM players WHERE id = ?').run(id(a));
    audit(null, 'admin_delete_player', { id: id(a) });
    console.log(r.changes ? `Player ${a} and all their chats deleted.` : `No player ${a}.`);
    break;
  }
  case 'keys': {
    const rows = keyTable();
    if (!rows.length) fail('No Gemini keys are configured (GEMINI_API_KEYS or GEMINI_API_KEYS_FILE).');
    console.table(rows);
    const orphans = db.prepare(`SELECT COUNT(*) AS n FROM players WHERE key_id IS NOT NULL AND key_id NOT IN (${rows.map(() => '?').join(',')})`).get(...rows.map((r) => r.id)).n;
    if (orphans) console.log(`${orphans} player(s) are on a key that is no longer in the list; they get a new one on their next prompt.`);
    break;
  }
  case 'move-key': {
    if (a === 'all') {
      db.prepare('UPDATE players SET key_id = NULL').run();
      console.log('Every player gets a key again on their next prompt, spread evenly over the current keys.');
    } else {
      need(db.prepare('SELECT id FROM players WHERE id = ?').get(id(a)), a);
      db.prepare('UPDATE players SET key_id = NULL WHERE id = ?').run(id(a));
      console.log(`Player ${a} gets the least used key on their next prompt.`);
    }
    audit(null, 'admin_move_key', { target: a });
    break;
  }
  case 'add-account': {
    if (!a) fail('Usage: add-account <name> [team]');
    try {
      const { account, password } = addAccount(a, b);
      audit(null, 'admin_add_account', { id: account.id, name: account.name });
      console.log(`${account.name}\t${password}\t(id ${account.id}${account.team ? `, team ${account.team}` : ''})`);
    } catch (err) { fail(err.message); }
    break;
  }
  case 'remove-account': {
    if (!a) fail('Usage: remove-account <name|all>');
    const names = a === 'all' ? listAccounts().map((x) => x.name) : [a];
    for (const name of names) {
      const acc = removeAccount(name);
      if (!acc) { console.log(`No account ${name}.`); continue; }
      db.prepare('DELETE FROM players WHERE id = ?').run(acc.id); // sessions, chats and messages go with it
      audit(null, 'admin_remove_account', { id: acc.id, name: acc.name });
      console.log(`Removed ${acc.name} (id ${acc.id}) and all their chats.`);
    }
    break;
  }
  case 'list-accounts': {
    console.table(listAccounts());
    break;
  }
  default:
    console.log('Commands: usage | player <id> | set-quota <id|all> <n> | reset-quota <id|all> | revoke <id> | disable <id> | enable <id> | export [file] | audit [n] | delete-player <id> | add-account <name> [team] | remove-account <name|all> | list-accounts');
}
