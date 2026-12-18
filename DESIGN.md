# Securinets AI design notes

**Subject:** the AI helper players use during the Securinets CTF (quals online, finals at INSAT, Tunis).
**Audience:** student and international CTF players, mid-challenge and a bit stressed.
**Job:** get a team unstuck fast while respecting a small shared prompt quota.
**Club voice:** "Everything starts from zero. All you need is curiosity." Friendly, direct, short sentences.

## The one memorable thing
A swarm of red embers (three.js) that condenses into the Securinets emblem on entry and then lives behind the whole app, reacting to the cursor and to the AI: it heats up while an answer is thinking and streaming.

## Palette
| Name | Hex | Use |
|---|---|---|
| Cold | `#0a0608` | page |
| Soot | `#151012` | panels, inputs |
| Seam | `#2a2225` | borders, used quota ticks |
| Ash | `#f1ece6` | primary text |
| Ash 2 | `#a59a95` | secondary text |
| Securinets red | `#e10600` | emblem, embers, send/enter, remaining quota |
| Hot orange / amber | `#ff2d1f` / `#ff7d70` | hottest embers, granted login, low quota |

## Type
- **Bricolage Grotesque** for the UI.
- **JetBrains Mono** for code and counters.
- Sentence case everywhere.

## Layout
- Login: the swarm fills the screen; a single card holds the platform username and password.
- Chat: ChatGPT-like structure (players expect it), with a drawer sidebar. No suggestion list and no fake history.
- Quota is **20 discrete ticks**, one per prompt.

## Motion
- Ease-out `cubic-bezier(0.23, 1, 0.32, 1)`.
- Only the intro is choreographed. After that, the swarm only responds to the cursor and to the chat state.
- Without WebGL, a still emblem is shown instead.

## Removed on purpose
- Easter eggs (`sudo`, `/flag`, the hidden console, the Konami code, the view-source and browser-console messages).
- Prompt suggestions and fake chat history.
