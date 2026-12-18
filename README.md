# Securinets AI

The AI assistant for Securinets CTF players. Every player signs in with **their own CTF platform username and password** and gets their own assistant: their own chats, their own prompt quota. Answers come from **Google Gemini**, through our server only, so API keys never reach a browser.

- **Frontend:** React 19, Vite 7, Tailwind CSS 4, three.js (the ember swarm), react-markdown + highlight.js. Fonts: Bricolage Grotesque (UI) and JetBrains Mono (code).
- **Server:** Node 24 with no npm packages at runtime, only Node's built-in HTTP, crypto and SQLite.
- **More:** design decisions are in [DESIGN.md](DESIGN.md), and the security design is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run it locally

You need three terminals:

```bash
npm install
npm run mock-ctfd   # a fake CTF platform on :8000 (alice/alice-pass, bob/bob-pass, carol/carol-pass; mallory is banned)
npm run api         # the API on :8787, reads .env.local
npm run dev         # the site on http://localhost:5173 (forwards /api to the API)
```

Copy `.env.example` to `.env.local` (git-ignored). The Gemini keys are read from `deploy/secrets/ (keys, git-ignored)` by default (git-ignored: copy `gemini_keys.example.txt` and fill it in, or get the file from the organizers), so the minimum is:

```
CTFD_URL=http://127.0.0.1:8000    # the mock; later the real platform
```

Every setting is listed in `server/config.js`, and the production ones are in `deploy/.env.example`. Set `LLM_MODE=fake` to get canned answers without spending a key.

```bash
npm test            # 23 end-to-end attack tests (mock platform + fake model, throwaway database)
```

## How it works

| | |
|---|---|
| Sign-in | The server checks the username and password against the CTF platform (CTFd) and never stores the password. It then sets its own `HttpOnly` session cookie for 24 hours. After 5 wrong passwords a username waits 30 s, then longer, up to 5 minutes. |
| Quota | Each player has 20 prompts (`QUOTA`), counted on the server. A prompt is reserved before the model is called and refunded if no answer comes. Stopping mid-answer still counts. There's one answer at a time per player and a 10 s cooldown. |
| Chats | Stored on the server per player. The browser sends only the new message; the server rebuilds the history, so nobody can inject fake turns or read another player's chats. |
| Gemini | **One key per player.** On their first prompt a player is tied to the key with the fewest players (with fewer keys than players, a few players share one, always the same few). If Google rate-limits that key, its players wait (`RATE_LIMITED`, with a countdown; the prompt is refunded) instead of borrowing someone else's key. A key Google rejects is retired and its players move to another. Model fallback on the same key: `gemini-3-flash-preview`, then `gemini-3.1-flash-lite`. At most 20 calls run at once. |
| Audit | Sign-ins, failures, prompts and admin actions go into the `audit` table. Players are told on the sign-in screen that chats are saved. |

### API

| Route | |
|---|---|
| `POST /api/auth/login` | `{ username, password }` → `{ player, usage }` and the session cookie |
| `POST /api/auth/logout` | |
| `GET /api/me` | `{ player: { id, name, teamName }, usage: { used, limit, cooldownSeconds } }` |
| `GET /api/conversations` | the player's chats with their messages |
| `POST /api/chat` | `{ conversationId \| null, message }` → the answer as streamed text. Headers: `X-Conversation-Id`, `X-Quota-Used`, `X-Quota-Limit` |
| `DELETE /api/conversations/:id` | |
| `GET /api/health` | key counts: total, resting, rejected (never the keys) |

Every `POST` and `DELETE` needs the `X-Requested-With: securinets-ai` header and an allowed `Origin`.

### Admin (on the server, over SSH)

```bash
npm run admin -- usage                 # every player: prompts used, sessions, last sign-in
npm run admin -- reset-quota 42        # 42 = the player's CTFd user id (or: all)
npm run admin -- set-quota 42 30
npm run admin -- revoke 42             # sign them out everywhere now
npm run admin -- disable 42            # ...and block them
npm run admin -- export chats.jsonl    # every conversation, for disputes
npm run admin -- audit 100
npm run admin -- keys                  # each key and how many players are on it
npm run admin -- move-key 42           # give player 42 a fresh key on their next prompt (or: all, after adding keys)
```

In Docker, use `docker compose exec api node server/admin.js usage` instead.

## Hosting on this PC (testing)

```bash
npm run host        # builds the site, then serves everything on http://localhost:8080
```

- Settings are in `.env.host.local` (git-ignored). It uses its own database in `data/host/` and **test accounts** (`AUTH_MODE=local`) instead of the CTF platform.
- Other devices on the same Wi-Fi can open `http://192.168.100.6:8080`. They need Windows Firewall to allow Node on that network; it asks the first time.
- It's plain HTTP, so use only test accounts here. Stop it with Ctrl+C in its terminal.

Test accounts (their passwords are stored only as hashes, in `data/host/accounts.json`):

```bash
npm run host:admin -- list-accounts
npm run host:admin -- add-account <name> [team]    # prints a random password once
npm run host:admin -- remove-account all            # deletes every test account and their chats
npm run host:admin -- usage
```

When the real platform is connected, run `remove-account all`, then set `AUTH_MODE=ctfd` and `CTFD_URL`.

## Hosting for the event (a real server)

1. Get a small Linux VM (2 vCPU / 4 GB is plenty for 80 players) with Docker, and point a domain at it.
2. Copy `deploy/.env.example` to `deploy/.env` and fill in the domain, the CTF platform URL and the quota.
3. Put the Gemini keys in `deploy/secrets/ (keys, git-ignored)` (git-ignored), one per line. Add more there (see [HANDOFF.md](HANDOFF.md)), then `admin move-key all` to spread players over them.
4. Run `docker compose up -d --build`. Caddy gets the HTTPS certificate by itself.
5. Before players arrive, sign in with a test platform account, ask one question, and run `admin usage`.

Open only ports 80 and 443. The database is the `ai-data` Docker volume: back it up during the event.

## Previewing UI states (development only)

In `npm run dev`, a query string previews a state without touching the real quota. Production builds ignore it.

| URL | State |
|-----|-------|
| `/?state=low` | 3 of 20 left |
| `/?state=exhausted` | 0 of 20: the input is disabled |
| `/?state=cooldown` | The send button counts down from 45s |
| `/?state=unavailable` | Sending fails with an error and a Retry button |

## Project layout

```
server/
  index.js        starts the API (and serves dist/ when STATIC_DIR is set)
  app.js          routes: sign-in, chats, quota, streaming
  auth.js         sessions and sign-in locks
  ctfd.js         checks a username + password against the CTF platform (the one file to swap)
  llm.js          Gemini: model fallback, concurrency cap
  keys.js         one key per player, rate-limit rests
  db.js           SQLite schema
  config.js       every setting, from environment variables
  admin.js        the admin command line
  dev/mockCtfd.js a fake CTF platform for development
  test/e2e.js     the attack tests
src/
  api/chatApi.js  the only place the UI talks to the server
  hooks/useChat.js chat state: conversations, quota, cooldown, errors, stop, retry
  gl/, lib/       the ember swarm and the emblem
  components/     Boot, Login, ChatApp, Sidebar, Message, CodeBlock, Composer, Quota, Stage
deploy/           Caddyfile, .env.example, secrets/ (keys, git-ignored)
Dockerfile, docker-compose.yml
```

## Entry sequence and interactions

- **Intro** (`Boot.jsx`): a cloud of red embers condenses into the Securinets emblem, then "Securinets AI" prints. It plays once per browser session; any key or click skips it. `/?intro` replays it.
- **Swarm**: the embers stay behind every screen and drift away from the cursor. They brighten while the AI is thinking, pulse when a prompt is spent, and dim behind a conversation so the text stays readable.
- **Shortcuts**: `N` new chat, `/` search chats.

## Logo

Made from the official vector logo (`securinets-logo-transparent.svg`):

- `src/lib/emblem.js`: the emblem as points the ember swarm forms.
- `public/securinets-emblem.svg`: emblem only, for small UI spots. `public/securinets-wordmark.svg`: the lettering.
- `public/securinets-logo.svg`: full transparent logo with the wordmark.
- `public/favicon.svg`, `favicon.png`, `apple-touch-icon.png`: the emblem on a dark rounded tile.

## Note for Windows machines with Application Control / Smart App Control

Some locked-down Windows setups block unsigned native `.node` binaries, which breaks Vite's bundler.
`package.json` therefore overrides `rollup` with `@rollup/wasm-node` (the official WebAssembly build). It works everywhere and is only a bit slower; remove the `overrides` block if you don't need it.
