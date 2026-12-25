# Contributing to MetaTicTacToe

Thanks for your interest in contributing! MetaTicTacToe is **Ultimate / Meta Tic-Tac-Toe** — a
TypeScript monorepo with one shared, framework-agnostic rules engine driving a **web** app and an
authoritative online server on Cloudflare Workers.

By contributing you agree that your contributions are licensed under the project's
[MIT License](LICENSE).

## The golden rule: the engine is the single source of truth

All game rules and AI live in [`@mtt/engine`](packages/engine) (`packages/engine/src`). **UIs must
never re-implement game logic** — they hold one `GameState` and replace it via the engine's immutable
functions. If you add or change a rule:

1. Make the change in `@mtt/engine`.
2. Add or update a [vitest](https://vitest.dev) test for it (`packages/engine/src/*.test.ts`).
3. Let the web app consume the new behavior — don't duplicate it in the UI.

Keep `@mtt/engine` framework-agnostic: **no React or DOM imports**, so it runs in the web app, a
Web Worker, tests, and the Cloudflare Worker alike.

## Project layout

```
packages/engine     @mtt/engine   — pure TS rules + AI + tests (no UI imports)
packages/theme      @mtt/theme    — shared modern-minimal design tokens
packages/protocol   @mtt/protocol — online wire types (reuses engine types)
packages/client     @mtt/client   — online client: session state machine, socket driver, token store + tests
packages/party      @mtt/party    — Cloudflare Workers game server + tests
web/                Vite + React + TS web app
```

See [`CLAUDE.md`](CLAUDE.md) for a deeper architecture tour (engine API, indexing, online design).

## Development setup

Requires **Node.js 22+** to run the game server locally and the web end-to-end tests (the Cloudflare
Worker tooling, `wrangler`, needs 22+). The shared packages, their tests, and the web app also run
on Node 20.

```bash
# 1. Shared packages (engine, theme, protocol, client, party) + tests/typecheck
npm install
npm test            # engine + protocol + client + party vitest suites
npm run typecheck   # typecheck all shared packages

# 2. Web app (standalone — its own node_modules)
cd web
npm install
npm run dev         # http://localhost:5173
npm run build
```

> `web/` is **not** a workspace member — it's a standalone npm project that references the shared
> packages by path alias.

### Running online play locally

```bash
npm run dev -w @mtt/party   # local game server at 127.0.0.1:1999
```

No secrets or accounts are needed for local development — the abuse gate (Turnstile + session tokens)
is **fail-open and disabled until its secrets are set**, so online play works out of the box locally.
See [`DEPLOY.md`](DEPLOY.md) for the production setup.

## Before you open a PR

- [ ] `npm test` passes.
- [ ] Web UI or online-flow changes: `cd web && npm run e2e` passes (Playwright; run
      `npx playwright install chromium` once).
- [ ] `npm run typecheck` passes.
- [ ] If you touched the web app: `npm run build --prefix web` succeeds.
- [ ] Rule/AI changes were made in `@mtt/engine` and covered by a vitest test.
- [ ] Online client behaviour changes were made in `@mtt/client` (not in the app's hook) and
      covered by a vitest test.
- [ ] New source files carry the SPDX header: `// SPDX-License-Identifier: MIT`.

CI runs these same checks on every PR (see [`.github/workflows/ci.yml`](.github/workflows/ci.yml)).

## Commit & branch conventions

- **Target `main`** with your PR. Merging deploys nothing; releases are a separate, manual step
  (see [`DEPLOY.md`](DEPLOY.md)).
- Use **[Conventional Commits](https://www.conventionalcommits.org/)**, matching the existing history:
  - `feat(web): live per-player match stats panel`
  - `fix(online): mint Turnstile session token on the share-link join path`
  - Common scopes: `engine`, `web`, `online`, `party`, `theme`.
- Keep PRs focused; describe the change and include screenshots / screen recordings for UI work.

## Reporting bugs & requesting features

Open an issue using the templates in [`.github/ISSUE_TEMPLATE`](.github/ISSUE_TEMPLATE). For questions
and ideas, use [Discussions](../../discussions). For **security issues, do not open a public issue** —
see [`SECURITY.md`](SECURITY.md).

## Code of conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md). By participating you agree to
uphold it.
