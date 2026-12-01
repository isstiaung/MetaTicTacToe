// SPDX-License-Identifier: MIT

/**
 * Client side of the online-play abuse gate (see `packages/party/src/auth.ts`).
 *
 * The browser solves a Cloudflare Turnstile challenge once (the `<Turnstile>` widget),
 * then trades that token here for a short-lived *session* token via `POST /auth`. The
 * session token is cached (in memory, mirrored to `sessionStorage` so a page refresh keeps it)
 * and handed to the socket on every (re)connect — so reconnects never trigger another challenge.
 *
 * Dev needs zero setup: the site key defaults to Turnstile's always-pass test key and the
 * dev Worker returns a placeholder token (its connect gate is disabled).
 */
import { createTokenStore } from '@mtt/client';

const PARTYKIT_HOST = import.meta.env.VITE_PARTYKIT_HOST ?? '127.0.0.1:1999';

/**
 * Turnstile **site** key (public — safe to ship). Defaults to Cloudflare's documented
 * "always passes" test key so local dev works untouched. Set `VITE_TURNSTILE_SITE_KEY`
 * to your real key for production.
 */
export const TURNSTILE_SITE_KEY =
  import.meta.env.VITE_TURNSTILE_SITE_KEY ?? '1x00000000000000000000AA';

const STORAGE_KEY = 'mtt.session';

// The token logic is shared with the mobile app (`@mtt/client`); the web app adds persistence in
// `sessionStorage`, so a token minted earlier in this tab survives a page refresh.
const tokens = createTokenStore({
  host: PARTYKIT_HOST,
  fetch: (url, init) => fetch(url, init),
  persist: {
    load: () => JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as unknown,
    save: (record) => sessionStorage.setItem(STORAGE_KEY, JSON.stringify(record)),
  },
});

/** True while a non-expired session token is cached (30s safety margin). */
export const hasSessionToken = (): boolean => tokens.hasValid();

/**
 * Epoch-ms at which the cached token stops counting as valid (0 if none) — when a fresh one
 * must be minted so later reconnects aren't rejected.
 */
export const sessionTokenExpiresAt = (): number => tokens.expiresAt();

/**
 * Exchange a freshly solved Turnstile token for a session token and cache it.
 * Throws if the server rejects the challenge or is unreachable.
 */
export const exchangeTurnstileToken = (turnstileToken: string): Promise<void> =>
  tokens.exchange(turnstileToken);

/**
 * The value PartySocket sends as `?token=` on each connection. Empty when no valid token
 * is cached (the menu mints one before navigating, so this is normally populated).
 */
export const currentSessionToken = (): string => tokens.current();
