# Deploying MetaTicTacToe

**Two Cloudflare Workers, deployed from a local checkout with one command.** Nothing deploys from
a branch: there is no git-connected build (Cloudflare Workers Builds) and no deploy workflow, so a
merge to `main` ships nothing by itself. Everything fits free hobby tiers (the only optional cost
is the Play Store's one-time $25, mobile only).

| Worker | What it is | Host | Config |
| --- | --- | --- | --- |
| `metatictactoe` | **Game server** — `POST /auth` + `wss /parties/*` (partyserver + Durable Objects) | `party.mttt.isstiaung.me` | `packages/party/wrangler.jsonc` |
| `metatictactoe-web` | **Web app** — the Vite SPA (assets-only worker) | `mttt.isstiaung.me` | `web/wrangler.jsonc` |

Players visit **`mttt.isstiaung.me`** (web worker); the app connects to **`party.mttt.isstiaung.me`**
(game server) for online play. Their `*.workers.dev` hosts are off: each Worker answers only on
its custom domain.

## Deploy: `npm run deploy`

Once per machine: `npm ci && npm ci --prefix web`, then `npx wrangler login` (wrangler needs
Node 22+). Then, on `main`:

```bash
npm run deploy                 # both workers
npm run deploy -- server       # the game server only
npm run deploy -- web          # the web app only
npm run deploy -- --dry-run    # build and bundle, upload nothing (combine with either)
```

[`scripts/deploy.sh`](scripts/deploy.sh) does the same four things every time:

1. **Refuses unless the checkout is `main`, clean, and equal to `origin/main`.** What is live is
   always a commit that went through a pull request and its checks — never local work.
2. **Runs `npm test` and `npm run typecheck`.** A failing test or type error ships nothing.
3. **Game server:** `npx wrangler deploy --config packages/party/wrangler.jsonc`. Its runtime
   **secrets** are set separately (see *Abuse gate* below) and persist across deploys.
4. **Web app:** `npm run build --prefix web`, then `npx wrangler deploy --config web/wrangler.jsonc`.

The web build reads two **public** values from `web/.env.production.local` (gitignored; Vite
inlines them into the bundle at build time — they are *not* secrets). The script stops if either
is missing, because the site would otherwise ship pointing at a local game server:

| Variable | Value |
| --- | --- |
| `VITE_PARTYKIT_HOST` | `party.mttt.isstiaung.me` |
| `VITE_TURNSTILE_SITE_KEY` | `0x4AAAAAADri3jNemOcHmzhE` (Turnstile **site** key) |

See [`web/.env.example`](web/.env.example).

### Keep Workers Builds disconnected

Neither worker should have a Git connection. A connected worker deploys on every push to its
branch, and posts a check on each commit that links to the Cloudflare dashboard — a URL that
includes the account ID. To check, or to disconnect: Cloudflare dashboard → **Workers & Pages** →
*(the worker)* → **Settings** → **Builds** → **Disconnect**.

### Custom domains

`custom_domain: true` in each `wrangler.jsonc` makes `wrangler deploy` provision the domain on the
`isstiaung.me` zone: `metatictactoe-web` → `mttt.isstiaung.me`, and `metatictactoe` →
`party.mttt.isstiaung.me`. A domain can attach to only **one** resource, so it must not already
be on another Worker or a Pages project.

## Offline (the service worker)

The web app is installable and works with no connection: **2 Players** and **vs Computer** run
entirely in the browser. Online play needs the network and says so. A production build ships a
service worker, `/sw.js` ([`web/offline/sw.js`](web/offline/sw.js), with the build's file list
filled in by [`web/offline/plugin.ts`](web/offline/plugin.ts)), which keeps one build of the app
in the browser.

**A service worker cannot be rolled back.** A browser keeps the last one it was given until it
is given another, so a bad worker is fixed only by deploying a better one. Before changing
anything in `web/offline`, run `npm run e2e --prefix web` — `web/e2e/offline.spec.ts` drives real
builds through every case below.

What it does:

- **Online, the page always comes from the network**, so a deploy shows up on the next load.
  The kept copy answers only when the network fails, errors, or takes more than four seconds.
- **A build is kept whole or not at all.** The host answers an unknown path with the app's page
  and a 200, so a file missing from a half-arrived release looks like HTML under a script's
  name; the worker refuses to keep that, and the previous build stays as it was.
- **A new worker waits until every tab running the old one has closed**, then takes over and
  drops the old build. Until then a tab opened with no connection gets the older build — whole,
  but not the newest. Reloading a tab is not enough; closing the app is.
- **Everything else is left alone:** the game server and Turnstile (other origins), anything
  that is not a GET, and `robots.txt`, `sitemap.xml` and `og.png`.
- On `localhost` it starts only at `/?offline`, so it does not linger on a port another project
  will use.

To **withdraw** offline support, deploy the web app built with `MTTT_OFFLINE=off`:

```bash
MTTT_OFFLINE=off npm run deploy -- web
```

That build registers no worker, and its `/sw.js` is [`web/offline/retire.js`](web/offline/retire.js),
which replaces the worker in every browser that has one, deletes what it kept, and removes
itself. Keep deploying with the flag for as long as browsers with the old worker may come back.
**Never delete `/sw.js` to switch it off:** the host would answer with the app's page, browsers
would refuse that as a script, and the old worker would stay for good.

After a deploy that touches `web/offline`, check the live site in a browser: the worker is in
charge after a second load, and the app reloads with the network off.

## Abuse gate — Turnstile connection gate (game server)

The game-server worker is publicly addressable (anyone with the host can open a socket), so online
play is gated: `onBeforeConnect` rejects a connection with **401** unless it carries a short-lived,
HMAC-signed session token. The browser earns that token by passing an invisible **Cloudflare
Turnstile** challenge and exchanging it at `POST /auth`. Both the mint and the connection are
**rate-limited per IP**. There are no accounts — this is bot/abuse mitigation, not identity auth.

The gate is **off until you configure it** (so local dev and CI stay zero-setup). Turn it on once:

1. **Create a Turnstile widget** — Cloudflare dashboard → Turnstile → *Add widget*. List your web
   hostname(s): **`mttt.isstiaung.me`** and `localhost`. Copy the **Site key** (public — it's the
   `VITE_TURNSTILE_SITE_KEY` build var above) and the **Secret key** (private — used below).

2. **Set the game-server worker's secrets** (the gate becomes active once *both* are set; they
   persist across deploys):
   ```bash
   cd packages/party
   echo "<your-turnstile-secret-key>" | npx wrangler secret put TURNSTILE_SECRET
   openssl rand -hex 32 | npx wrangler secret put AUTH_SECRET   # signs session tokens
   ```
   (No redeploy needed for secrets to take effect, but a deploy is harmless.)

3. **The web build already has the site key**: `VITE_TURNSTILE_SITE_KEY` in
   `web/.env.production.local` (above).

**Verify** the live gate (should print `401`; `--http1.1` matters — over HTTP/2 the WebSocket
`Upgrade` is dropped, the request never reaches the gate, and you get a misleading `404`):
```bash
curl -s -o /dev/null -w '%{http_code}\n' --max-time 5 --http1.1 \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H 'Sec-WebSocket-Version: 13' \
  https://party.mttt.isstiaung.me/parties/main/TEST
```

Notes:
- **Off until configured:** no `AUTH_SECRET` → gate disabled (dev). `AUTH_SECRET` without
  `TURNSTILE_SECRET` → `/auth` **fails closed** (503 `turnstile_not_configured`) instead of issuing
  unchallenged tokens. Set **both** for real protection.
- **Test keys** (Cloudflare-documented): the web defaults to the always-pass site key
  `1x00000000000000000000AA`; its matching secret is `1x0000000000000000000000000000000AA`.
- Tune the limits in [`packages/party/wrangler.jsonc`](packages/party/wrangler.jsonc) (`ratelimits`)
  and the session TTL / CORS origin (`WEB_ORIGIN`) in `packages/party/src/server.ts`. `WEB_ORIGIN`
  is `"*"` (fine — `/auth` requires a Turnstile solve); tighten to `https://mttt.isstiaung.me` if you like.

## Mobile — later

Not deployed yet. When ready: set `mobile/app.json` → `expo.extra.partykitHost` to
`party.mttt.isstiaung.me`, then build with EAS (`eas build -p android --profile preview` for a
shareable APK, or `--profile production` + Play Store). EAS must see the monorepo root so `packages/*`
resolve (metro `watchFolders` + the `postinstall` symlink) — follow Expo's monorepo guide.

> **Heads-up:** the mobile client solves Turnstile in a WebView (`TurnstileModal`). A *real* site
> key only renders on its allow-listed hostnames, so also set `expo.extra.turnstileSiteKey` and
> `expo.extra.turnstilePageOrigin` (the web app's origin, e.g. `https://mttt.isstiaung.me`) in
> `mobile/app.json` before pointing it at the gated production server.

## Local dev

```bash
npm run dev -w @mtt/party   # game server on 127.0.0.1:1999 (clients' default host)
cd web && npm run dev       # Vite dev server (defaults VITE_PARTYKIT_HOST to 127.0.0.1:1999)
npm test                    # engine + party tests
npm run typecheck           # all shared packages
```
