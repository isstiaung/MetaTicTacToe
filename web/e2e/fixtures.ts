import { test as base, expect } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';

/**
 * Stand-in for Cloudflare's Turnstile script: "solves" every challenge at once. The local game
 * server does not verify challenges (no secrets set), so everything after this — the `/auth`
 * exchange, the session token, the socket — is the real thing.
 */
const TURNSTILE_STUB = `
  window.turnstile = {
    render(_el, options) { setTimeout(() => options.callback('e2e-token'), 0); return 'e2e-widget'; },
    remove() {},
    reset() {},
  };
`;

interface PlayerOptions {
  /**
   * Go through the real sign-in (challenge → `POST /auth` → token) instead of starting with a
   * token in hand. The game server rate-limits `/auth` per IP — locally too — and every browser
   * profile here shares one IP, so only the tests that are about signing in should spend a mint.
   */
  signIn?: boolean;
}

async function prepare(page: Page, name?: string, options: PlayerOptions = {}): Promise<void> {
  await page.route('https://challenges.cloudflare.com/**', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: TURNSTILE_STUB }),
  );
  await page.addInitScript(
    ({ playerName, token }) => {
      // Skip the first-run rules explainer, and give the player a saved name if asked.
      localStorage.setItem('mtt.seenRules', '1');
      if (playerName && !localStorage.getItem('mtt.name')) localStorage.setItem('mtt.name', playerName);
      // A session token as the local server issues it (its connect gate is off, so any value
      // passes), valid for an hour.
      if (token && !sessionStorage.getItem('mtt.session')) {
        sessionStorage.setItem('mtt.session', JSON.stringify({ token: 'dev', expMs: Date.now() + 3_600_000 }));
      }
    },
    { playerName: name, token: !options.signIn },
  );
}

/** A separate browser profile (own storage, so own player id), ready to play as `name`. */
export async function newPlayer(
  browser: Browser,
  name: string,
  options: PlayerOptions = {},
): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await prepare(page, name, options);
  return page;
}

export const test = base.extend({
  page: async ({ page }, use) => {
    await prepare(page);
    await use(page);
  },
});

export { expect };

/** The button for one cell; boards and cells are numbered 1–9, row by row. */
export const cell = (page: Page, board: number, n: number) =>
  page.getByRole('button', { name: new RegExp(`^Sub-board ${board}, cell ${n},`) });

export const playableCells = (page: Page) => page.locator('button.cell--playable');
