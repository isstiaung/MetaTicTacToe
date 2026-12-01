// SPDX-License-Identifier: MIT

/**
 * Client side of the online abuse gate (see `packages/party/src/auth.ts`).
 *
 * The app solves a Cloudflare Turnstile challenge, then trades that token at `POST /auth` for a
 * short-lived *session* token. The store caches it and hands it to the socket on every
 * (re)connect, so reconnects never trigger another challenge. Everything environment-specific —
 * `fetch`, the clock, optional persistence — is injected, so this runs unchanged on web and
 * React Native and is unit-testable.
 */

/** Tokens are treated as expired this long before their real expiry. */
export const EXPIRY_MARGIN_MS = 30_000;

/** Lifetime assumed for a token that carries no expiry (the dev server's placeholder). */
export const FALLBACK_LIFETIME_MS = 60 * 60 * 1000;

export interface TokenRecord {
  token: string;
  /** Epoch-ms at which the server stops accepting the token. */
  expMs: number;
}

/** The slice of `fetch` the store uses. */
export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface TokenStoreDeps {
  /** The game server's host, e.g. `127.0.0.1:1999` or `party.example.com`. */
  host: string;
  fetch: FetchLike;
  now?: () => number;
  /** Optional persistence (web keeps the token in `sessionStorage` across refreshes). */
  persist?: {
    load(): unknown;
    save(record: TokenRecord): void;
  };
}

export interface TokenStore {
  /** True while a non-expired token is cached (with a safety margin). */
  hasValid(): boolean;
  /** Epoch-ms at which the cached token stops counting as valid — 0 if there is none. */
  expiresAt(): number;
  /** The token to send as `?token=` on a connection; '' when none is valid. */
  current(): string;
  /** Trade a solved Turnstile token for a session token and cache it. Throws on failure. */
  exchange(turnstileToken: string): Promise<void>;
}

/** Whether `host` is a development server: loopback or a private-network address. */
export function isLocalHost(host: string): boolean {
  return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|localhost|0\.0\.0\.0)/.test(host);
}

/** Local hosts speak http; a deployed Worker speaks https. */
export function authBaseUrl(host: string): string {
  return `${isLocalHost(host) ? 'http' : 'https'}://${host}`;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Minimal base64 decoder — React Native has no `atob` in its type lib. */
function decodeBase64(input: string): string {
  const str = input.replace(/=+$/, '');
  let output = '';
  let bc = 0;
  let bs = 0;
  for (let i = 0; i < str.length; i += 1) {
    const idx = B64.indexOf(str.charAt(i));
    if (idx === -1) continue;
    bs = bc % 4 ? bs * 64 + idx : idx;
    if (bc++ % 4) output += String.fromCharCode(255 & (bs >> ((-2 * bc) & 6)));
  }
  return output;
}

/** Best-effort read of `{ exp }` (unix seconds) from a session token's payload; 0 if absent. */
export function decodeExpMs(token: string): number {
  try {
    const [payload] = token.split('.');
    const b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const { exp } = JSON.parse(decodeBase64(b64)) as { exp?: unknown };
    return typeof exp === 'number' ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}

function isTokenRecord(value: unknown): value is TokenRecord {
  const r = value as Partial<TokenRecord> | null;
  return typeof r?.token === 'string' && typeof r.expMs === 'number';
}

export function createTokenStore(deps: TokenStoreDeps): TokenStore {
  const now = deps.now ?? Date.now;
  let cached: TokenRecord | null = null;

  // Restore a token minted earlier (e.g. before a page refresh), so it isn't challenged again.
  try {
    const stored = deps.persist?.load();
    if (isTokenRecord(stored)) cached = stored;
  } catch {
    // Storage unavailable or corrupt — a fresh token will be minted instead.
  }

  const expiresAt = (): number => (cached === null ? 0 : cached.expMs - EXPIRY_MARGIN_MS);
  const hasValid = (): boolean => cached !== null && now() < expiresAt();

  return {
    hasValid,
    expiresAt,
    current: () => (hasValid() ? (cached as TokenRecord).token : ''),
    async exchange(turnstileToken) {
      const res = await deps.fetch(`${authBaseUrl(deps.host)}/auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ turnstileToken }),
      });
      if (!res.ok) throw new Error(`auth failed (${res.status})`);
      const { token } = (await res.json()) as { token?: unknown };
      if (typeof token !== 'string' || !token) throw new Error('auth returned no token');
      cached = { token, expMs: decodeExpMs(token) || now() + FALLBACK_LIFETIME_MS };
      try {
        deps.persist?.save(cached);
      } catch {
        // Storage unavailable — the in-memory token still works until a refresh.
      }
    },
  };
}
