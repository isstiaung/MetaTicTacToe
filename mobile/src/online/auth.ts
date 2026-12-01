// SPDX-License-Identifier: MIT

/**
 * Client side of the online-play abuse gate (see `packages/party/src/auth.ts`) for mobile.
 *
 * Mirrors `web/src/online/auth.ts`: a Cloudflare Turnstile challenge is solved once (via the
 * `TurnstileModal` WebView), traded here for a short-lived *session* token at `POST /auth`,
 * cached in memory, and handed to the socket on every (re)connect — so reconnects never trigger
 * another challenge.
 *
 * Dev needs zero setup: the site key defaults to Turnstile's always-pass test key and the dev
 * Worker's connect gate is disabled (it returns a placeholder token).
 */
import { createTokenStore, isLocalHost } from '@mtt/client';
import { PARTYKIT_HOST } from './config';

// The token logic is shared with the web app (`@mtt/client`). On mobile the token lives in
// memory only: a cold start simply runs the challenge again.
const tokens = createTokenStore({
  host: PARTYKIT_HOST,
  fetch: (url, init) => fetch(url, init),
});

/**
 * Whether the app is pointed at a development game server. Those run with the connect gate off,
 * so a failed challenge (say, no internet for Cloudflare's script on a LAN) need not block play.
 */
export const IS_DEV_SERVER = isLocalHost(PARTYKIT_HOST);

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
 * The value PartySocket sends as `?token=` on each connection. Empty when no valid token is
 * cached (the online menu mints one before connecting, so this is normally populated).
 */
export const currentSessionToken = (): string => tokens.current();
