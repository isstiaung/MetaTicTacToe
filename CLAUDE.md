# CLAUDE.md

Guidance for working in this repository.

## What this is

**MetaTicTacToe** is **Ultimate / Meta Tic-Tac-Toe**: a 3×3 grid of nine small tic-tac-toe
boards. Winning a small board claims that cell on the meta board; winning three claimed cells in
a line wins the game — and your move's cell position dictates which board your opponent must play
in next.

This repo is a **TypeScript monorepo**: one shared, framework-agnostic rules engine drives a
**web** app and a **React Native (Expo)** app — a TypeScript port of an earlier native-Android (Java) app.
Both apps support local 2-player, a vs-computer AI, and online (internet) PvP.

## Structure

```
MetaTicTacToe/
├─ package.json          # npm workspaces root (workspaces: packages/*)
├─ tsconfig.base.json    # shared TS compiler options
├─ CLAUDE.md             # this file
├─ packages/
│  ├─ engine/            # @mtt/engine — pure TS rules + AI + vitest tests (NO UI imports)
│  ├─ theme/             # @mtt/theme — shared modern-minimal design tokens
│  ├─ protocol/          # @mtt/protocol — online wire types (reuses engine types) + room-code helpers + tests
│  ├─ client/            # @mtt/client — online client: session state machine + socket driver + token store + tests
│  └─ party/             # @mtt/party — Cloudflare Workers server (partyserver, reuses @mtt/engine) + tests
├─ web/                  # Vite + React + TS  (standalone; aliases the shared packages) + Playwright e2e
└─ mobile/               # Expo React Native + TS, Android target (standalone; symlinks them)
```

## The engine is the single source of truth

All rules and AI live in `@mtt/engine` (`packages/engine/src`). **UIs must never re-implement game
logic** — they hold one `GameState` and replace it via the engine's immutable functions.

Public API (`packages/engine/src/index.ts`):
- Types: `Player` (`'X'|'O'`), `Cell` (`Player|null`), `Outcome` (`Player|'draw'|null`),
  `SubBoard` (`{cells: Cell[9]; winner: Outcome}`), `Move` (`{board; cell}`),
  `GameState` (`{boards: SubBoard[9]; currentPlayer; activeBoard: number|null; winner; lastMove}`),
  `Difficulty` (`'easy'|'medium'|'hard'`; `DIFFICULTIES` and `DIFFICULTY_LABEL` list and name
  them — UIs render the picker from these, so a new level needs no UI change).
- `createGame()` · `applyMove(state, board, cell)` (immutable, **throws on illegal move**) ·
  `getLegalMoves(state)` · `isLegalMove(state, board, cell)` · `allowedBoards(state)` ·
  `metaCells(state)` · `lineWinner(cells)` · `isFinished(subBoard)` · `other(player)` ·
  `forfeit(state, loser)` (ends a game early; throws if already over) ·
  `chooseAiMove(state, difficulty?, rng?, limits?)` (`null` only when the game is over; `limits` =
  `{maxNodes?, maxTimeMs?, maxDepth?}`) · `searchBestMove(state, limits?)` (the `hard` search with
  its score, depth and node count — for tests and analysis) · `evaluatePosition(state, player)` ·
  `LINES`.
- **Indexing:** sub-boards and cells are `0..8` row-major (`0` = top-left … `8` = bottom-right).

### Game rules (enforced by the engine)
- X moves first; turns alternate.
- A move in cell `i` routes the opponent to sub-board `i`. **Free-move exception:** if sub-board
  `i` is already finished, the opponent may play any unfinished board (`activeBoard === null`).
- A sub-board is won by 3-in-a-row; its winner claims that meta cell. Three claimed meta cells in
  a line wins the game; all boards finished with no line is a draw.
- AI: `easy` = mostly random (always grabs an immediate win) — beatable; `medium` = the `hard`
  search capped at two plies (beats `easy`, loses to `hard`; the default); `hard` = iterative-
  deepening negamax with alpha-beta, bounded by a node budget and a ~250ms time cap. Every
  candidate is searched to the same depth before going deeper, and the deepest *completed* depth
  decides, so moves stay fast on slow phones without comparing moves at unequal depths. The
  search (`ai.ts`) does **not** call `applyMove`: it loads the position into typed arrays and
  makes/unmakes moves in place, with lookup tables for sub-board outcomes and a best-move table
  for ordering. `ai.test.ts` pins it to a plain minimax written with the public rules, so the
  engine functions remain the source of truth — change a rule and that test tells you if the
  search disagrees. The web app runs the AI in a Web Worker (`web/src/ai`); mobile runs it on the
  JS thread (time-capped).

These rules are a faithful TS port of the original Android `Board.java` / `EntireBoard.java`.

## Design

`@mtt/theme` (`packages/theme/src/tokens.ts`) holds the **modern-minimal** language — cool off-white
paper, indigo X / emerald O, soft cool shadows, rounded cards, big X/O glyphs, ~120–260ms motion.
The active board glows; non-playable boards dim; finished boards fade with a translucent winner
glyph. **Evolve the look here once** — both apps consume these tokens, so changes propagate.

## Offline (web)

The web app is a PWA: `web/public/site.webmanifest` makes it installable, and a service worker
(`web/offline/sw.js`, written into production builds as `/sw.js` by the Vite plugin
`web/offline/plugin.ts`; registered by `web/src/offline.ts`) keeps one build in the browser so
2 Players and vs Computer work with no connection. **A deployed service worker cannot be rolled
back** — browsers keep the last one they were given — so change it only with
`web/e2e/offline.spec.ts` passing, and never delete `/sw.js`; `MTTT_OFFLINE=off` builds the
worker that withdraws it. The rules it follows, and why, are in `DEPLOY.md` ("Offline") and at
the top of `sw.js`. The dev server has no worker.

## How the apps consume the shared packages

The packages are **source-only** (`main` → `src/index.ts`, no build step). `web/` and `mobile/`
are **standalone** npm projects (their own `node_modules`), not workspace members — this sidesteps
Metro's monorepo-hoisting pain. They reference `@mtt/engine` / `@mtt/theme` / `@mtt/protocol` / `@mtt/client` by **path alias**
to the TS source (adding a shared package means touching every place listed here):
- **web** — `vite.config.ts` `resolve.alias` + `server.fs.allow` (repo root); `tsconfig` `paths`.
- **mobile** — `metro.config.js` `watchFolders` = repo root, plus a `resolveRequest` that points
  each `@mtt/*` name straight at its `src/index.ts` (package `exports` resolution stays on, as
  react-native needs it; the shared packages are the exception because they are unbuilt source),
  plus a `postinstall` (`scripts/link-shared.js`) that symlinks the packages into
  `mobile/node_modules` (Expo scopes Metro's server to the app root, so the symlink is
  required); `tsconfig` `paths`.

## Online play (internet PvP)

Online matches use an **authoritative server that reuses `@mtt/engine`** — the same rules run
server-side, so clients can't cheat or desync. Transport is WebSockets on **Cloudflare Workers +
Durable Objects** (via `partyserver`; one Durable Object = one match room, keyed by a short code).

- **`@mtt/protocol`** is the shared wire contract (`ClientMessage` / `ServerMessage`, reusing the
  engine's `GameState`) plus the room-code helpers (`generateRoomCode` / `normalizeRoomCode` /
  `isValidRoomCode` — 4 chars, no ambiguous O/I/0/1). The server and both clients import it.
- **`@mtt/party`** (`packages/party`) is the server: `src/room.ts` is a **pure, unit-tested
  reducer** (seat assignment + reclaim-by-`playerId`, one seat per connection, turn + legality via
  the engine, rematch once the game has ended — **seats swap** so the other player opens — claim
  the win after the opponent has been offline `CLAIM_WIN_AFTER_MS` (60s), disconnect);
  leaving withdraws that player's rematch request; `src/messages.ts` validates every inbound
  frame (shape, types, name length) before the reducer sees it; `src/server.ts` is a thin Cloudflare Workers adapter (`partyserver`) with
  Durable-Object-storage-backed rooms, which also tracks which sockets belong to which player (a
  late close of a stale socket doesn't mark a reconnected player offline). The room state
  (`sync`) is sent **only to seated connections** — nothing on connect, nothing to a refused
  third player — so a room code alone doesn't let anyone watch. First joiner = X,
  second = O, a third is rejected (`room_full`). The server is the **only writer** of
  `GameState`; clients render the broadcast `sync` and never call `applyMove` online.
- **Clients**: the online logic is shared in **`@mtt/client`** (no React, no DOM, no
  `partysocket` import). `src/session.ts` is the session as an **explicit state machine** — a
  pure `transition(state, event) → {state, effects}` over the phases `idle → connecting →
  joining → joined` (link `up`/`down`) or `rejected`, plus `toView` for the flat shape screens
  render. `src/client.ts` is the driver that owns the socket and performs the effects (join on
  every open, intents dropped unless seated on a live link, idempotent leave). `src/token.ts` is
  the session-token store. Each app's `useOnlineGame` hook (`web/src/online`, `mobile/src/online`)
  is a ~30-line adapter: a `partysocket` factory (auto-reconnect — covers backgrounded phones),
  the persisted identity, and `useSyncExternalStore`. React Native lacks two browser globals
  `partysocket` reaches for, so the mobile hook passes the socket its own `id` (made with
  `expo-crypto`; there is no global `crypto`) and imports `mobile/src/online/polyfills.ts`
  (`MessageEvent`) first — without either, the socket never opens or dies on its first message.
  **Change online behaviour in `@mtt/client` with a test, not in the hooks.** Players set a display name and get a stable
  anonymous `playerId`, persisted locally (localStorage / AsyncStorage). The board components
  are reused unchanged; online just feeds server state and locks input off-turn.
- **Host config:** web reads `VITE_PARTYKIT_HOST` (default `127.0.0.1:1999`); mobile reads
  `app.json` `extra.partykitHost`. Local dev: web / iOS-sim use `127.0.0.1:1999`, the **Android
  emulator** uses `10.0.2.2:1999`, a **physical device** uses the dev machine's LAN IP. Production is
  **two Cloudflare Workers** — `metatictactoe` (game server, `party.mttt.isstiaung.me`,
  `packages/party/wrangler.jsonc`) and `metatictactoe-web` (the Vite app, `mttt.isstiaung.me`,
  `web/wrangler.jsonc`) — both deployed **from a local checkout of `main`** with
  `npm run deploy` (`scripts/deploy.sh`: tests and typecheck first, then `wrangler deploy`).
  Nothing deploys from a branch — no git-connected builds, no deploy workflow. See `DEPLOY.md`.
- **Abuse gate (anonymous, no accounts):** because the Worker is publicly addressable, the
  `fetch` handler gates the socket in `onBeforeConnect` — it refuses (404) any room name that is
  not a room code, rejects (401) any connection without a valid short-lived HMAC **session
  token**, and rate-limits per IP (`ratelimits` in `wrangler.jsonc`). The client earns a token by passing an invisible **Cloudflare Turnstile**
  challenge (web: `web/src/online/Turnstile.tsx`; mobile: a WebView in
  `mobile/src/components/TurnstileModal.tsx`) and exchanging it at `POST /auth`; the socket reuses
  the token across reconnects, and both apps mint a fresh one before it expires while in a room
  (web also keeps it in `sessionStorage` across refreshes). If the challenge or the exchange
  fails, both apps **block with a retry** rather than enter a room that would be refused; mobile
  additionally offers "Continue anyway" when pointed at a local dev server (`IS_DEV_SERVER`),
  where the gate is off. Mobile's gate is one `Gate` union in `mobile/App.tsx`
  (`hidden | challenging | failed`); a dismissed or failed token refresh is re-offered a minute
  later. The pure token logic lives in
  `packages/party/src/auth.ts` (unit tested). The gate is **disabled until its secrets
  (`TURNSTILE_SECRET`, `AUTH_SECRET`) are set**, so dev and CI need no setup; with only
  `AUTH_SECRET` set, `/auth` fails closed (503) rather than mint unchallenged tokens. See
  `DEPLOY.md` §4.

Scoped out for now: random matchmaking, accounts, spectators, chat, match history.

## Commands

| Task | Command |
| --- | --- |
| Install root (shared packages) | `npm install` |
| Tests (engine + protocol + client + party) | `npm test` |
| Web end-to-end (real browser + local game server) | `cd web && npm run e2e` (first time: `npx playwright install chromium`) |
| Typecheck all packages | `npm run typecheck` |
| Online server — dev | `npm run dev -w @mtt/party` (→ `127.0.0.1:1999`) |
| Deploy to production (from `main`; see `DEPLOY.md`) | `npm run deploy` · one worker: `npm run deploy -- server` / `-- web` |
| Web — dev / build | `cd web && npm run dev` · `npm run build` |
| Mobile — dev / Android | `cd mobile && npx expo start` · `npx expo start --android` |
| Mobile — typecheck / bundle check | `cd mobile && npm run typecheck` · `npx expo export --platform android` |

After any `npm install` in `mobile/`, the shared-package symlinks are recreated by `postinstall`
(or run `npm run link-shared`). Running on a real device/emulator is a local step (Android SDK).

## Conventions

- TypeScript everywhere. Keep `@mtt/engine` framework-agnostic (no React/DOM/RN imports) so it runs
  in web, React Native, tests, and a worker.
- New work goes in `packages/`, `web/`, `mobile/`.
- Add or change a rule? Do it in `@mtt/engine` with a vitest test, then let the UIs use it.
- State that is really a set of modes is modelled as one: a discriminated union plus a pure
  transition function (`room.ts` on the server, `session.ts` on the client), not a handful of
  booleans. A value that can be computed from state (e.g. "the AI is thinking" = it is the AI's
  turn) is derived, never stored.

## Where the tests are

| What | Where | Notes |
| --- | --- | --- |
| Rules, AI | `packages/engine/src/*.test.ts` | `ai.test.ts` checks the fast search against plain minimax |
| Online client machine, driver, token store | `packages/client/src/*.test.ts` | fake socket; no network |
| Room reducer, message validation, auth | `packages/party/src/{room,messages,auth}.test.ts` | includes random-sequence invariants |
| Workers adapter (connections, alarm) | `packages/party/src/server.test.ts` | `partyserver` mocked |
| Client ↔ server together | `packages/party/src/integration.test.ts` | real `@mtt/client` against the real `GameServer`, in memory |
| Web UI in a browser | `web/e2e/*.spec.ts` | Playwright; starts `wrangler dev` + Vite; only Turnstile's script is stubbed |
| Offline (service worker) | `web/e2e/offline.spec.ts` | production builds on a local server that can go down, slow, fail, or switch release |

Mobile has no UI tests: CI typechecks it and bundles it with Metro (`expo export`).
