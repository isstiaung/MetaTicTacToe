// SPDX-License-Identifier: MIT

import { describe, it, expect, vi } from 'vitest';
import {
  EXPIRY_MARGIN_MS,
  FALLBACK_LIFETIME_MS,
  authBaseUrl,
  createTokenStore,
  decodeExpMs,
  isLocalHost,
} from './token';
import type { FetchLike, TokenRecord } from './token';

/** A token shaped like the server's: base64url(JSON payload) + '.' + signature. */
function tokenWithExp(expSeconds: number): string {
  return `${base64url(JSON.stringify({ exp: expSeconds }))}.c2lnbmF0dXJl`;
}

/** Unpadded base64url of an ASCII string, as the server's tokens use. */
function base64url(text: string): string {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  for (let i = 0; i < text.length; i += 3) {
    const [a, b, c] = [text.charCodeAt(i), text.charCodeAt(i + 1), text.charCodeAt(i + 2)];
    out += abc[a >> 2] + abc[((a & 3) << 4) | ((b || 0) >> 4)];
    if (!Number.isNaN(b)) out += abc[((b & 15) << 2) | ((c || 0) >> 6)];
    if (!Number.isNaN(c)) out += abc[c & 63];
  }
  return out;
}

const respond = (status: number, body: unknown): FetchLike =>
  vi.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => body }));

describe('authBaseUrl', () => {
  it('uses http for local hosts and https for deployed ones', () => {
    for (const host of ['127.0.0.1:1999', 'localhost:1999', '10.0.2.2:1999', '192.168.0.105:1999', '172.16.4.2:1999']) {
      expect(authBaseUrl(host)).toBe(`http://${host}`);
    }
    for (const host of ['party.example.com', 'x.workers.dev', '172.32.0.1:1999']) {
      expect(authBaseUrl(host)).toBe(`https://${host}`);
      expect(isLocalHost(host)).toBe(false);
    }
    expect(isLocalHost('10.0.2.2:1999')).toBe(true);
  });
});

describe('decodeExpMs', () => {
  it('reads exp (seconds) as milliseconds, for payloads of every padding length', () => {
    for (const exp of [1, 1_800_000_000, 18_000_000_000, 180_000_000_000]) {
      expect(decodeExpMs(tokenWithExp(exp))).toBe(exp * 1000);
    }
  });

  it('returns 0 for tokens without a readable expiry', () => {
    for (const bad of ['dev', '', 'a.b.c', '!!!.sig', `${base64url('{"exp":"soon"}')}.s`]) {
      expect(decodeExpMs(bad)).toBe(0);
    }
  });
});

describe('createTokenStore', () => {
  const T0 = 1_800_000_000_000;

  it('has no token to begin with', () => {
    const store = createTokenStore({ host: 'h', fetch: respond(200, {}), now: () => T0 });
    expect(store.hasValid()).toBe(false);
    expect(store.expiresAt()).toBe(0);
    expect(store.current()).toBe('');
  });

  it('exchanges a Turnstile token and caches the session token until just before it expires', async () => {
    let now = T0;
    const token = tokenWithExp(T0 / 1000 + 600);
    const fetch = respond(200, { token });
    const store = createTokenStore({ host: 'party.example.com', fetch, now: () => now });

    await store.exchange('turnstile-solve');
    expect(fetch).toHaveBeenCalledWith('https://party.example.com/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ turnstileToken: 'turnstile-solve' }),
    });
    expect(store.current()).toBe(token);
    expect(store.expiresAt()).toBe(T0 + 600_000 - EXPIRY_MARGIN_MS);

    now = store.expiresAt() - 1;
    expect(store.hasValid()).toBe(true);
    now = store.expiresAt();
    expect(store.hasValid()).toBe(false);
    expect(store.current()).toBe('');
  });

  it('gives the dev placeholder token a fallback lifetime', async () => {
    const store = createTokenStore({ host: '127.0.0.1:1999', fetch: respond(200, { token: 'dev' }), now: () => T0 });
    await store.exchange('x');
    expect(store.current()).toBe('dev');
    expect(store.expiresAt()).toBe(T0 + FALLBACK_LIFETIME_MS - EXPIRY_MARGIN_MS);
  });

  it('throws, and keeps the previous token, when the server refuses or returns nothing', async () => {
    const good = tokenWithExp(T0 / 1000 + 600);
    let reply: { status: number; body: unknown } = { status: 200, body: { token: good } };
    const store = createTokenStore({
      host: 'h',
      now: () => T0,
      fetch: async () => ({ ok: reply.status === 200, status: reply.status, json: async () => reply.body }),
    });
    await store.exchange('x');

    reply = { status: 403, body: { error: 'challenge_failed' } };
    await expect(store.exchange('x')).rejects.toThrow('auth failed (403)');
    reply = { status: 200, body: {} };
    await expect(store.exchange('x')).rejects.toThrow('no token');
    reply = { status: 200, body: { token: 42 } };
    await expect(store.exchange('x')).rejects.toThrow('no token');
    expect(store.current()).toBe(good);
  });

  it('propagates a network failure', async () => {
    const store = createTokenStore({ host: 'h', fetch: async () => Promise.reject(new Error('offline')) });
    await expect(store.exchange('x')).rejects.toThrow('offline');
  });

  it('persists a minted token and restores it in a new store', async () => {
    let saved: TokenRecord | null = null;
    const persist = { load: () => saved, save: (r: TokenRecord) => void (saved = r) };
    const token = tokenWithExp(T0 / 1000 + 600);
    await createTokenStore({ host: 'h', fetch: respond(200, { token }), now: () => T0, persist }).exchange('x');
    expect(saved).toEqual({ token, expMs: T0 + 600_000 });

    const restored = createTokenStore({ host: 'h', fetch: respond(500, {}), now: () => T0 + 1000, persist });
    expect(restored.current()).toBe(token);
  });

  it('ignores corrupt, expired or unreadable persisted data', () => {
    const fetch = respond(200, {});
    for (const load of [
      () => 'garbage',
      () => ({ token: 5, expMs: 'x' }),
      () => null,
      () => ({ token: 'old', expMs: T0 - 1 }),
      () => {
        throw new Error('storage disabled');
      },
    ]) {
      const store = createTokenStore({ host: 'h', fetch, now: () => T0, persist: { load, save: () => {} } });
      expect(store.hasValid()).toBe(false);
    }
  });

  it('still caches in memory when saving fails', async () => {
    const store = createTokenStore({
      host: 'h',
      fetch: respond(200, { token: 'dev' }),
      persist: {
        load: () => null,
        save: () => {
          throw new Error('quota');
        },
      },
    });
    await store.exchange('x');
    expect(store.current()).toBe('dev');
  });
});
