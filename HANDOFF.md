# Handoff: putting Securinets AI online

This is for whoever runs the server for the event. The app is built and tested; what's left needs the real server and the real CTF platform, which the person who built it did not have.

**The Gemini key is not in this repository** (it's public). You get it separately as a file, `gemini_keys.txt`: put it in `deploy/secrets/` (that folder is git-ignored, so it can't be committed by accident). Never commit it or paste it anywhere public: GitHub reports leaked Google keys and Google disables them. If it leaks, delete the key in Google AI Studio and make a new one.

## What's done

- Players sign in with their CTF platform (CTFd) username and password. The server checks them with the platform and never stores the password.
- Each player has their own chats, their own prompt quota (20 by default), and their own Gemini key (see "API keys" below).
- Admin commands, an audit log, strict security headers, Docker and Caddy (HTTPS) files.
- 23 end-to-end tests, run with `npm test`. They also run on GitHub on every push.

## What's left (in order)

1. **Get from the CTF platform team:**
   - the platform's URL (`https://…`);
   - whether it runs in **users mode or teams mode** (if teams mode and players without a team must be refused, set `CTFD_REQUIRE_TEAM=true`);
   - one **test account** on the platform, to try the sign-in.
2. **Get more Gemini keys.** There is **only one key** right now (the `gemini_keys.txt` you were sent), so every player would share it and hit Google's limit fast. The sheet `API Keys Sheet.xlsx` is an empty template for collecting them: each club member makes keys at https://aistudio.google.com/apikey with their own Google account (keys from different accounts have separate limits). Aim for at least one key per 2–3 players. Paste them into `deploy/secrets/gemini_keys.txt`, one per line.
3. **Get a server:** a small Linux VM (2 vCPU, 4 GB) with Docker, and a domain (for example `ai.securinets.tn`) pointing at it. Open only ports 80 and 443.
4. **Configure:** `cp deploy/.env.example deploy/.env`, then fill in `SITE_DOMAIN`, `PUBLIC_ORIGIN`, `CTFD_URL`, `CTFD_REQUIRE_TEAM` and `QUOTA`.
5. **Start it:** `docker compose up -d --build`. Caddy gets the HTTPS certificate by itself.
6. **Test it with the real platform** (this has never been tested: it was built against a fake copy of CTFd):
   - sign in with the test account, with a wrong password first, then the right one;
   - ask one question and check that an answer arrives;
   - `docker compose exec api node server/admin.js usage` shows the player with 1 prompt used;
   - `docker compose exec api node server/admin.js keys` shows the player on a key.
   If the sign-in fails with "platform down" while the platform is up, the platform's login page probably differs from standard CTFd: `server/ctfd.js` is the one file to adapt.
7. **Rehearse before the event:** a few people sign in at once, one uses up their quota, and an admin revokes someone mid-chat (`revoke <id>`).
8. **During the event:** back up the `ai-data` Docker volume now and then (it holds the database), and keep an eye on `admin usage` and `admin keys`.

## API keys: how they're used

- On their first question, each player is tied to the key with the fewest players on it. They keep that key. The database stores only a short hash of it, never the key.
- If Google rate-limits a player's key, that player (and the few sharing the key) see "You can ask again in N seconds", with a countdown. The prompt is not counted. They do **not** borrow another player's key.
- If Google rejects a key (deleted or wrong), it's retired and its players move to another key automatically.
- After adding keys to the file, restart (`docker compose restart api`) and run `admin move-key all` so players spread over the new keys.

## Admin commands

Run inside the container: `docker compose exec api node server/admin.js <command>`.

| Command | What it does |
|---|---|
| `usage` | every player: prompts used, sessions, last sign-in |
| `player <id>` | one player (the id is their CTFd user id) |
| `set-quota <id\|all> <n>` | change a limit |
| `reset-quota <id\|all>` | set used prompts back to 0 |
| `revoke <id>` | sign them out everywhere now |
| `disable <id>` / `enable <id>` | block or unblock |
| `keys` | each key and how many players are on it |
| `move-key <id\|all>` | give a player (or everyone) a fresh key on their next prompt |
| `export chats.jsonl` | every conversation, for disputes |
| `audit 100` | the last 100 events |

## Developing on a laptop

```bash
npm install
npm run mock-ctfd   # a fake CTF platform: alice/alice-pass, bob/bob-pass
npm run api         # the API (copy .env.example to .env.local first)
npm run dev         # http://localhost:5173
npm test
```

More detail: [README.md](README.md), the security design in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), and the design choices in [DESIGN.md](DESIGN.md).
