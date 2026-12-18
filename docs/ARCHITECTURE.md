# Securinets AI: per-player architecture (80 players)

**Goal:** every player signs in with their **CTFd account** and gets their own assistant with their own quota. Assume the users are attackers, because they are CTF players. They will try to steal the API keys, bypass the quota, forge or replay logins, read other players' chats, take the service down, and make the AI leak something.

**Core principle:** the browser is never trusted. Everything that matters (identity, quota, history, API keys) lives on the server. The AI is given nothing worth stealing.

---

## 1. Overview

```
 Player browser ──HTTPS──▶ Caddy (TLS, HSTS, 64 KB body limit, streaming)
                              │
                              ▼
                           API service (server/, Node 24, no npm packages at runtime)
                              ├─ serves the React build (dist/) with a strict CSP
                              ├─ /api/*  sessions, quota, chats, audit log
                              ├─ SQLite (Node's built-in driver, WAL) on a Docker volume
                              ├─ ──HTTPS──▶ CTF platform (CTFd): checks username + password at sign-in
                              └─ ──HTTPS──▶ Google Gemini (one key per player + model fallback; keys only exist here)
```

- One small VM (2 vCPU / 4 GB) is plenty for 80 players.
- It's deployed with Docker Compose: `caddy` + `api`, with the database on a volume.
- Only ports 80 and 443 are open. Admins get in over SSH only.

## 2. Sign-in with the CTF platform account (built)

Players type the **same username and password they use on the CTF platform**. There are no extra tokens to hand out, no CTFd plugin to install, and bans on CTFd apply here too.

### The flow (`server/ctfd.js`)

```
1. Browser  POST /api/auth/login {username, password}   (same origin, HTTPS)
2. API      GET  CTFd /login            → a CTFd session cookie + the form's CSRF nonce
3. API      POST CTFd /login            → a redirect means the password is right; the form again means wrong
4. API      GET  CTFd /api/v1/users/me  → CTFd user id + name (403 if the account is banned)
            GET  CTFd /api/v1/teams/me  → team name, if any
5. API      GET  CTFd /logout           → that CTFd session is thrown away
6. API      creates the player (keyed on the CTFd user id, never on the name) and our own session
```

- The password exists only in memory for that one call. It is **never stored, logged or echoed**. The tests check the database files and the server logs for it.
- Every failure gets the same message ("Wrong username or password"), whether or not the user exists.
- **Brute force, without letting anyone lock others out.** The whole venue shares one IP, and usernames are public on the scoreboard, so there are no long lockouts:
  - **Per username:** after 5 wrong passwords there's a 30 s wait, which doubles with each further failure up to 5 minutes. Locking a rival costs them seconds.
  - **Per IP:** 60 failures a minute, as a rate limit rather than a lockout.
  - **Queue to CTFd:** at most 20 sign-ins in flight in total, and 8 per IP. Anything over that gets "try again in a few seconds", so a flood can't fill the queue. Our calls to CTFd's `/login` are spaced 600 ms apart, because CTFd rate-limits `/login` per IP and every sign-in comes from this server.
  - **Audit log:** a failed sign-in records only a short hash of the username, since players sometimes type their password into that box.
- If CTFd is down, sign-in says so ("The CTF platform isn't answering") instead of "wrong password". Players who are already signed in are not affected.
- **Trade-off:** players hand their platform password to our server, so it must be served over HTTPS only, and the server must be trusted like the platform itself. The alternative that avoids this is the CTFd-plugin hand-off (a signed ticket). That can replace `server/ctfd.js` later without touching anything else.
- **Check once you have the real platform:**
  - the CTFd version still uses the `nonce` field and redirects on success (CTFd 3.x does);
  - whether it runs in users or teams mode (`CTFD_REQUIRE_TEAM`);
  - that `CTFD_URL` is the HTTPS address.

### Sessions (`server/auth.js`)

| Decision | Why |
|---|---|
| A random 256-bit session id in an `HttpOnly; Secure; SameSite=Strict` cookie named `__Host-sai_session`. Only its SHA-256 is stored | Not readable by JavaScript, revocable instantly, **no JWT** to forge, and a database leak doesn't leak live sessions |
| Lifetime of **24 hours** (`SESSION_HOURS`) | Each player signs in once for the event, so CTFd isn't hit 80 times every 2 hours |
| At most 3 sessions per player; older ones are dropped | Limits account sharing |
| Every write needs `X-Requested-With: securinets-ai` and an allowed `Origin` | CSRF protection on top of SameSite |
| `admin revoke` / `admin disable` take effect on the next request | A ban takes effect immediately |
| Not tied to IP addresses | The whole INSAT network sits behind one shared address |

## 3. Quota: enforced only on the server

- Every player has a limit (for example 20 prompts for the event). **The client never sends usage numbers**, only the question.
- The quota is reserved **atomically, before** calling the model:
  `UPDATE players SET used = used + 1 WHERE id = ? AND used < quota RETURNING used`.
  No row updated means "quota exhausted". Firing 50 requests in parallel can't sneak past the limit.
- If the model fails or returns nothing, the prompt is refunded. If the player presses Stop after text has arrived, it counts.
- **One request in flight per player**, enforced with a per-player lock. A second one gets `429 BUSY`.
- **Cooldown** between prompts (`COOLDOWN_SECONDS`, default 10 s), stored server-side. It starts only once an answer arrives.
- **Hard caps:** at most 4,000 characters of input, 2,048 output tokens, at most 90 s per answer, and only the last 12 messages of history are sent to the model.

## 4. Conversations: no IDOR, no forged history

- Conversations and messages are stored on the server, each tagged with `player_id`.
  Every query is `WHERE id = ? AND player_id = :session_player`, so trying other ids gets `404`.
- Ids are random UUIDv4s, which aren't guessable. Even so, the ownership check above is what actually protects them.
- **The client sends only `{conversationId, message}`.** The server rebuilds the history from its own database. Players can't inject fake "assistant" turns or a fake system prompt into the context.

## 5. LLM gateway: keys and abuse

- **API keys exist only in the API container** (a secrets file with 0600 permissions, never in the build, never logged, never returned in errors).
- **One key per player** (`server/keys.js`): on their first prompt a player is tied to the key with the fewest players, stored as a short hash in `players.key_id`. With fewer keys than players, a few players share a key, always the same few, so one heavy user only slows down their key-mates. A key that gets `429` rests for the time Google gives (default a minute) and **its players wait** (`RATE_LIMITED`, prompt refunded); they never borrow another player's key. A key that gets `401`/`403` is retired and its players move to the least used live key. Different owners' keys usually belong to different Google projects, so their quotas add up.
- **Model fallback:** `gemini-3-flash-preview` with light thinking, then `gemini-3.1-flash-lite` if a model is busy or silent for 15 s.
- **Global concurrency cap** (for example 20 calls to Gemini at once, the rest queued) so a burst can't burn every key.
- The server can only make outgoing connections to `generativelanguage.googleapis.com`.

## 6. Prompt injection: assume the prompt leaks

- **The AI holds no secrets**: no flags, no challenge solutions, no other players' data, no tools, no internet access, no database access. Anything in the system prompt should be treated as public.
- "Don't hand out full exploits" is a **policy**, and a determined player can talk around it. It is not a security boundary. If a challenge must not be solvable with AI help, that has to be guaranteed by the challenge design, not by the prompt.
- Every prompt and answer goes into the audit log (players are told so on the login screen). That's useful for fairness disputes and for spotting abuse.

## 7. Web hardening

- **Markdown rendering:** react-markdown with **no raw HTML** (the current setup); `javascript:` and `data:` links are stripped. Tested with `<img onerror>`, `<script>`, `[x](javascript:alert(1))` and similar.
- **Headers** (set by the API on every response; Caddy adds HSTS):
  - a strict CSP: `default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'`
  - `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`
- **CSRF:** the `SameSite=Strict` cookie, plus every write request must carry the right `Origin` and an `X-Requested-With` header.
- **No CORS**: the site and the API are on the same origin.
- **Limits:**
  - Request bodies: 64 KB at Caddy, 32 KB at the API, 4 KB for sign-in.
  - Request and header timeouts on the API.
  - Per-player limits (quota, one answer at a time, cooldown) and sign-in locks.
  - Caddy has no per-IP rate limit built in. Add the `caddy-ratelimit` module or a firewall rule if the venue needs it.
- **Errors:** generic messages for players, details only in server logs. Tokens and keys never appear in logs.

## 8. Admin and operations

- Admin is a **command-line tool over SSH**, not a web panel, so there's no admin login to attack. It covers:
  - `usage`: a live table of every player, prompts used, sessions and last login
  - `player <id>`: one player's details
  - `set-quota <id|all> <n>`
  - `reset-quota <id|all>`
  - `revoke <id>`: ends their sessions now (a CTFd ban also blocks them at the next sign-in)
  - `disable <id>` / `enable <id>`
  - `export [file]`: every conversation, as JSONL
  - `audit [n]`: the last audit events
- **Monitoring:** health of the key pool, error rate, answer time, players near their limit. Alert when fewer than 5 keys are healthy.
- Back up the database every hour during the event.
- The container runs as non-root with a read-only filesystem and dropped Linux capabilities.

## 9. Test before players touch it

- A load test with 80 simulated players, a 5-minute burst.
- **An internal pentest by club members.** Hand them this document and a test CTFd account and ask them to break:
  - password brute force and the sign-in locks
  - login CSRF
  - quota races
  - IDOR on conversations
  - forged sessions
  - XSS through answers
  - stealing the key
- A rehearsal run: sign in with a platform account, use up a quota, ban the test user on CTFd, then revoke them mid-chat.

## 10. Status

Built and tested (`npm test`: 21 attack tests against the mock CTFd and a fake model):

- Platform username and password sign-in.
- Server-side sessions.
- Brute-force locks.
- CSRF checks.
- An atomic per-player quota with refunds.
- One answer at a time per player.
- Cooldown.
- History rebuilt on the server.
- Ownership checks (no IDOR).
- Stop keeps partial text.
- One key per player, with model fallback on that key.
- Global concurrency cap.
- Audit log.
- Admin CLI.
- Strict CSP.
- Docker and Caddy files.

Still to do:
1. Point `CTFD_URL` at the real platform and sign in with a test account.
2. Put the keys file the organizers send into `deploy/secrets/gemini_keys.txt`.
3. Run a load test with 80 simulated players.
4. Run an internal pentest by club members.
5. Have a rehearsal: sign in, use up a quota, then revoke mid-chat.
