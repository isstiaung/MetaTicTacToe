import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests of the real web app in a real browser, against the real game server
 * (`wrangler dev`) — no mocks except Cloudflare's Turnstile script (see `e2e/fixtures.ts`).
 * Run with `npm run e2e`; both servers are started (or reused) automatically.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // The game server. Its abuse gate is off without secrets, so no setup is needed.
      command: 'npm run dev -w @mtt/party',
      cwd: '..',
      port: 1999,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: 'npm run dev -- --host 127.0.0.1 --port 5173 --strictPort',
      url: 'http://127.0.0.1:5173',
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
  ],
});
