# MetaTicTacToe

**Ultimate / Meta Tic-Tac-Toe** — nine tic-tac-toe boards inside one big board, where your move decides where your opponent must play next. Built as a TypeScript monorepo: one shared game engine powering a **web** app and its online game server, with local 2-player, a vs-computer AI, and online PvP.

### ▶️ Play now: **[mttt.isstiaung.me](https://mttt.isstiaung.me)** — free, no sign-up

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB)
![Vite](https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=white)
![Vitest](https://img.shields.io/badge/tested%20with-Vitest-6E9F18?logo=vitest&logoColor=white)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

> This started life as a native Android (Java) app and was rewritten in TypeScript as a web app around a shared rules engine.

https://github.com/user-attachments/assets/3daab8d8-45e2-45e9-b852-0513a334eef1

*A 33-second look at the game: how a move sends your opponent to a board, the free-move case, and playing a friend online or the computer. The video has no sound.*

## How to play

You play on a 3×3 grid of nine small tic-tac-toe boards.

- **X** always moves first; turns alternate.
- The **cell** you play in decides **which board** your opponent must play in next. Play the top-right cell → they must play in the top-right board.
- **Free move:** if you're sent to a board that's already finished, you may play in **any** open board.
- Win a small board to **claim** that square on the big board. Get **three claimed squares in a row** to win the game.
- All boards finished with no line → it's a **draw**.

📖 Full rules: <https://isstiaung.me/meta-tictactoe-rules-6ac9bc68d079>

## Features

- 🎮 **Local 2-player** (pass-and-play)
- 🤖 **Vs-computer** with Easy, Medium and Hard difficulty (iterative-deepening alpha-beta search)
- 🌐 **Online PvP** — play a friend over the internet via a shareable link or room code (authoritative server, reconnect, rematch with sides swapped, claim the win if your opponent leaves)
- 📴 **Installable, and works offline** — add it to your phone's home screen; 2 Players and vs Computer need no connection
- 🧠 **One shared rules engine** — the web app and the server can never disagree on the rules
- 🎨 **Modern-minimal design** from one token system; the active board glows, finished boards fade
- ♿ Accessible and responsive web client (keyboard play, focus management, reduced-motion)

## Repository layout

```
MetaTicTacToe/
├─ packages/
│  ├─ engine/   # @mtt/engine   — pure-TS rules + AI (no UI), with vitest tests
│  ├─ theme/    # @mtt/theme    — shared modern-minimal design tokens
│  ├─ protocol/ # @mtt/protocol — online wire types (shared by server + clients)
│  ├─ client/   # @mtt/client   — online client state machine + socket driver (no React, no DOM)
│  └─ party/    # @mtt/party    — Cloudflare Workers server (partyserver, reuses the engine)
├─ web/         # Vite + React + TypeScript
└─ CLAUDE.md    # contributor / agent guide (deep detail)
```

`web/` is a standalone app that consumes the shared packages by **path alias to their TypeScript source** — no build step for the shared code. See [`CLAUDE.md`](CLAUDE.md) for the wiring details.

## Getting started

**Prerequisites:** Node.js 22+ and npm (20 is enough for everything except the local game server and the web end-to-end tests).

```bash
git clone git@github.com:isstiaung/MetaTicTacToe.git
cd MetaTicTacToe
npm install        # installs the shared packages (engine, theme, protocol, client, party)
npm test           # run the engine, protocol, client and server test suites
```

### Run the web app

```bash
cd web
npm install
npm run dev        # http://localhost:5173
npm run build      # type-check + production build to web/dist
```

### Engine tests & types

```bash
npm test           # vitest (rules, routing + free-move, win/draw, AI, room codes, online client, server)
cd web && npm run e2e   # Playwright: the web app in a real browser against a local game server
npm run typecheck  # typecheck all shared packages
```

## Online multiplayer

Online matches run through a small **authoritative server that reuses `@mtt/engine`** (so the rules
can't be cheated or desynced), over WebSockets on **Cloudflare Workers + Durable Objects** (via
[partyserver](https://github.com/cloudflare/partykit/tree/main/packages/partyserver)) — one room
per match, keyed by a shareable code. Players set a display name; reconnect and rematch are built in.

Run the server locally:

```bash
npm run dev -w @mtt/party     # serves ws://127.0.0.1:1999
npm test -w @mtt/party        # server-logic tests
```

Point the web app at it with `VITE_PARTYKIT_HOST` (defaults to `127.0.0.1:1999`). Open two tabs → Create in one, Join with the code in the other.

Deploy to your own Cloudflare account (free) with `npm run deploy -w @mtt/party` (`wrangler deploy`),
then set the host values to the resulting `*.workers.dev` URL. See [`DEPLOY.md`](DEPLOY.md).

> **Forking?** `packages/party/wrangler.jsonc` and `web/wrangler.jsonc` route to this project's own
> domains (`party.mttt.isstiaung.me`, `mttt.isstiaung.me`). Change or remove their `routes` before
> deploying to your account, or the deploy fails on a zone you don't own.

## Architecture

The heart of the project is **`@mtt/engine`** — a small, pure, framework-agnostic TypeScript module that owns all the rules and the AI. It exposes an immutable `GameState` and functions like `createGame`, `applyMove` (throws on illegal moves), `getLegalMoves`, `isLegalMove`, and `chooseAiMove`. The UI holds one `GameState` and replaces it via the engine — it never re-implements the rules.

Because the engine has no UI or platform dependencies, the **same code** runs in the browser, in tests, in a Web Worker (the web app's AI), and on the online game server.

The look comes from **`@mtt/theme`**, a single set of design tokens (palette, spacing, type, motion, shadows), so the design stays consistent and evolves from one place.

## Roadmap

- 🤝 **Random matchmaking** — quick-match with a stranger (online play today is private room codes)
- 🏆 Match history / simple accounts
- 🎚️ More AI difficulty tuning

## The original Android app

The first version of MetaTicTacToe was a native Android app written in Java; it's no longer maintained, and the rules in `@mtt/engine` are a faithful port of its logic.

A React Native (Expo) app also lived in `mobile/` until December 2026. It was removed because the web app installs to a phone's home screen and works offline, which covers the same ground; it remains in the git history (last at commit `18da31b`).

## License

[**MIT**](LICENSE). You're free to use, copy, modify, and distribute this code, including commercially, as long as the copyright and license notice are kept. It comes **without any warranty** — see [`LICENSE`](LICENSE) for the full text.
