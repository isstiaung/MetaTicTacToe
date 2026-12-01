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

async function prepare(page: Page, name?: string): Promise<void> {
  await page.route('https://challenges.cloudflare.com/**', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: TURNSTILE_STUB }),
  );
  await page.addInitScript((playerName) => {
    // Skip the first-run rules explainer, and give the player a saved name if asked.
    localStorage.setItem('mtt.seenRules', '1');
    if (playerName && !localStorage.getItem('mtt.name')) localStorage.setItem('mtt.name', playerName);
  }, name);
}

/** A separate browser profile (own storage, so own player id), ready to play as `name`. */
export async function newPlayer(browser: Browser, name: string): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await prepare(page, name);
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
