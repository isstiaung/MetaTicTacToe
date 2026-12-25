import type { BrowserContext, Page } from '@playwright/test';
import { cell, expect, playableCells, test } from './fixtures';
import { makeBuilds, ORIGIN, startSite } from './offlineSite';
import type { Builds, Site } from './offlineSite';

/**
 * The service worker (`web/offline`), tested on production builds of the app. A worker cannot be
 * rolled back once browsers have it, so every way it meets the network is exercised here: no
 * connection, a slow or failing server, a new release, a release that only half arrived, a lost
 * cache, and being switched off.
 *
 * The dev server has no worker, so these tests serve their own builds (`offlineSite.ts`), one
 * after another on a fixed port — hence serial.
 */
test.describe.configure({ mode: 'serial' });
test.use({ baseURL: ORIGIN });

let builds: Builds;
let site: Site;

test.beforeAll(async () => {
  builds = makeBuilds();
  site = await startSite(builds.a.dir);
});
test.afterAll(async () => {
  await site?.close();
});
test.beforeEach(() => {
  site.dir = builds.a.dir;
  site.condition = 'up';
  site.pageDelayMs = 0;
  site.missing.clear();
});

/** Open the app and wait until its worker has kept the build; the next load is under the worker. */
async function install(page: Page): Promise<void> {
  await page.goto('/?offline'); // on this machine the worker starts only when asked for
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
}

/** As `install`, then load again so the page is run by the worker. */
async function installed(page: Page): Promise<void> {
  await install(page);
  await page.reload();
  expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
}

/** Every kept build, by cache name, with the paths it holds. */
const kept = (page: Page) =>
  page.evaluate(async () => {
    const builds: Record<string, string[]> = {};
    for (const name of await caches.keys()) {
      const requests = await (await caches.open(name)).keys();
      builds[name] = requests.map((request) => new URL(request.url).pathname).sort();
    }
    return builds;
  });

/** Which build a page is: the path of its (hashed) main script. */
const buildOf = (page: Page) =>
  page.evaluate(() => new URL(document.querySelector<HTMLScriptElement>('script[type=module]')!.src).pathname);

const mainScript = (files: string[]) => files.find((file) => /^\/assets\/index-.*\.js$/.test(file))!;
const aiChunk = (files: string[]) => files.find((file) => file.startsWith('/assets/aiWorker-'))!;

async function playsTwoPlayers(page: Page): Promise<void> {
  await page.getByRole('button', { name: '2 Players' }).click();
  await cell(page, 5, 1).click();
  await expect(cell(page, 5, 1)).toHaveAccessibleName(/X placed here/);
}

/** Start a game against the computer; resolves with the URL of the AI's worker script. */
async function playsTheComputer(page: Page): Promise<string> {
  const worker = page.waitForEvent('worker');
  await page.getByRole('button', { name: 'vs Computer' }).click();
  await playableCells(page).first().click();
  await expect(page.locator('.cell--O')).toHaveCount(1);
  return new URL((await worker).url()).pathname;
}

/** Ask the browser to check for a new worker now, and report how its install ended. */
const update = (page: Page) =>
  page.evaluate(async () => {
    const registration = (await navigator.serviceWorker.getRegistration())!;
    await registration.update();
    const worker = registration.installing ?? registration.waiting;
    if (!worker) return 'nothing new';
    if (worker.state === 'installing') {
      await new Promise((resolve) => worker.addEventListener('statechange', resolve, { once: true }));
    }
    return worker.state;
  });

test('on this machine the worker starts only at /?offline', async ({ page }) => {
  await page.goto('/');
  await page.waitForTimeout(500); // registration, if any, follows the load event
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
});

test('keeps the whole build, and nothing it does not need', async ({ page }) => {
  await install(page);
  expect(await kept(page)).toEqual({ [`mttt-${builds.a.version}`]: [...builds.a.files].sort() });
  for (const path of ['/robots.txt', '/sitemap.xml', '/og.png', '/sw.js']) {
    expect(builds.a.files).not.toContain(path);
  }
});

test('opens and plays with no connection', async ({ page }) => {
  await install(page);
  site.condition = 'down';
  await page.reload();
  await playsTwoPlayers(page);
});

test('plays the computer with no connection, though that part was never loaded online', async ({ page }) => {
  await install(page);
  site.condition = 'down';
  await page.reload();

  // The AI runs in its worker, whose script the page had never asked for.
  const script = await playsTheComputer(page);
  expect(script).toBe(aiChunk(builds.a.files));
  const fetched = await page.evaluate(async (url) => {
    const response = await fetch(url);
    return [response.status, response.headers.get('content-type')];
  }, script);
  expect(fetched).toEqual([200, 'text/javascript']);
});

test('says so when online play is picked with no connection', async ({ context }) => {
  // A visitor with no session token yet (the shared `page` starts with one), so the sign-in
  // step — which needs the network — is what they meet.
  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem('mtt.seenRules', '1'));
  await install(page);
  site.condition = 'down';
  await page.reload();
  await context.setOffline(true);

  await page.getByRole('button', { name: 'Play Online' }).click();
  await expect(page.getByText('You’re offline.')).toBeVisible();
  await expect(page.getByText('Verifying')).toHaveCount(0);
});

test('leaves what it was not built for to the network', async ({ page }) => {
  await installed(page);
  const robots = () =>
    page.evaluate(() =>
      fetch('/robots.txt').then(
        (response) => response.headers.get('content-type'),
        () => 'no answer',
      ),
    );
  expect(await robots()).toBe('text/plain');
  site.condition = 'down';
  expect(await robots()).toBe('no answer'); // not the app's page under another name
});

test('a slow or failing server gets the kept page', async ({ page }) => {
  await installed(page);

  site.pageDelayMs = 12_000;
  const started = Date.now();
  await page.reload();
  await expect(page.getByRole('button', { name: '2 Players' })).toBeVisible();
  expect(Date.now() - started).toBeLessThan(9_000);

  site.pageDelayMs = 0;
  site.condition = 'failing';
  await page.reload();
  await playsTwoPlayers(page);
});

test('a release is shown at once, kept in the background, and takes over once every tab has closed', async ({
  page,
  context,
}) => {
  await installed(page);
  expect(await buildOf(page)).toBe(mainScript(builds.a.files));

  site.dir = builds.b.dir;
  await page.reload();
  // Online, the page always comes from the network: the new release, straight away.
  expect(await buildOf(page)).toBe(mainScript(builds.b.files));
  // Its worker keeps the new build and waits; the old worker still runs this tab.
  await expect
    .poll(() => page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration())?.waiting)), {
      timeout: 15_000,
    })
    .toBe(true);
  expect(Object.keys(await kept(page)).sort()).toEqual(
    [`mttt-${builds.a.version}`, `mttt-${builds.b.version}`].sort(),
  );

  // The connection goes. The new page finds the part it had not loaded yet in the build the
  // waiting worker kept.
  site.condition = 'down';
  expect(await playsTheComputer(page)).toBe(aiChunk(builds.b.files));

  // Loaded again with no connection, the tab gets the build its worker kept — older, but whole.
  await page.reload();
  expect(await buildOf(page)).toBe(mainScript(builds.a.files));
  expect(await playsTheComputer(page)).toBe(aiChunk(builds.a.files));

  // With every tab closed the new worker takes over, and the old build is dropped.
  await page.close();
  const next = await reopenedUnder(context, mainScript(builds.b.files));
  expect(Object.keys(await kept(next))).toEqual([`mttt-${builds.b.version}`]);
  expect(await playsTheComputer(next)).toBe(aiChunk(builds.b.files));
});

/**
 * Open the app, with no tab left open in between, until it comes up as `build`. A waiting
 * worker takes over only once nothing is open, which the browser does in its own time.
 */
async function reopenedUnder(context: BrowserContext, build: string): Promise<Page> {
  for (let attempt = 0; ; attempt += 1) {
    const page = await context.newPage();
    await page.goto('/?offline');
    if ((await buildOf(page)) === build) return page;
    if (attempt === 40) throw new Error(`the app never came up as ${build}`);
    await page.close();
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

test('a release that only half arrived is not kept; the old build stays whole', async ({ page }) => {
  await installed(page);

  site.dir = builds.b.dir;
  site.missing.add(aiChunk(builds.b.files)); // the host answers for it with the app's page
  expect(await update(page)).toBe('redundant');
  expect(Object.keys(await kept(page))).toEqual([`mttt-${builds.a.version}`]);

  site.condition = 'down';
  await page.reload();
  expect(await buildOf(page)).toBe(mainScript(builds.a.files));
  expect(await playsTheComputer(page)).toBe(aiChunk(builds.a.files));

  // Once the release is all there, the next check finishes the update.
  site.condition = 'up';
  site.missing.clear();
  expect(await update(page)).toBe('installed');
});

test('a kept build that is lost comes back on the next visit', async ({ page }) => {
  await installed(page);
  await page.evaluate(async () => {
    for (const name of await caches.keys()) await caches.delete(name);
  });

  await page.reload();
  await expect.poll(() => kept(page)).toEqual({ [`mttt-${builds.a.version}`]: [...builds.a.files].sort() });

  site.condition = 'down';
  await page.reload();
  await playsTwoPlayers(page);
});

test('a kept build lost after the server moved on is not replaced by a mix of two builds', async ({ page }) => {
  await installed(page);
  await page.evaluate(async () => {
    for (const name of await caches.keys()) await caches.delete(name);
  });

  site.dir = builds.b.dir;
  await page.reload();
  expect(await update(page)).toBe('installed');
  // The old worker could not get its own files back, so it keeps nothing; the new one has its own.
  expect(await kept(page)).toEqual({ [`mttt-${builds.b.version}`]: [...builds.b.files].sort() });
});

test('switching offline off removes the worker and what it kept, and it can be switched on again', async ({
  page,
}) => {
  await installed(page);

  site.dir = builds.off;
  await page.reload();
  await expect
    .poll(
      () =>
        page.evaluate(async () => [
          (await navigator.serviceWorker.getRegistrations()).length,
          (await caches.keys()).length,
        ]),
      { timeout: 15_000 },
    )
    .toEqual([0, 0]);
  await page.reload();
  expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
  await playsTwoPlayers(page);

  site.dir = builds.a.dir;
  await install(page);
  site.condition = 'down';
  await page.reload();
  await playsTwoPlayers(page);
});
