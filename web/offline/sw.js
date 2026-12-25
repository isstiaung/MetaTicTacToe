// SPDX-License-Identifier: MIT
//
// The service worker: keeps one build of the app in the browser so it opens and plays with no
// connection. `plugin.ts` writes it into the build as /sw.js, filling in VERSION and FILES.
//
// A browser keeps the last worker it was given, so this file cannot be rolled back, and it
// cannot be withdrawn by deleting it. Read "Offline" in DEPLOY.md before changing it.
//
// The rules:
//   - A build is kept whole or not at all, and a page only ever gets files that belong together.
//   - Online, the page and the plainly named files always come from the network. The kept copy
//     answers only when the network fails, errors, or is too slow.
//   - A file with a hash in its name is its contents, so any kept copy of it is the right one.
//   - Everything else is left alone: other origins (the game server, Turnstile), anything that
//     is not a GET, and same-origin files this build does not list.
//   - A new worker waits until every tab running the old one has closed. It never takes over a
//     page that was loaded by another build.

const VERSION = '__VERSION__';
/** Every path this build needs: the page ('/') and its files. */
const FILES = ['__FILES__'];

const PREFIX = 'mttt-';
const CACHE = PREFIX + VERSION;
const PAGE = '/';
/** Vite puts every file it names by content hash under this folder. */
const HASHED = '/assets/';
/** How long the network gets before a kept copy answers instead. */
const PATIENCE_MS = 4000;

self.addEventListener('install', (event) => {
  event.waitUntil(keepBuild());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(dropOtherBuilds());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Matched by path alone, so a query (`/?room=K7P2`) still finds the page.
  const path = url.pathname;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, PAGE));
    event.waitUntil(keepBuildIfLost());
  } else if (path.startsWith(HASHED)) {
    event.respondWith(cacheFirst(request, path));
  } else if (FILES.includes(path)) {
    event.respondWith(networkFirst(request, path));
  }
});

/**
 * Fetch every file of this build, and keep them only if every one arrived and is what it should
 * be. The host answers an unknown path with the app's page and a 200, so a file that is missing
 * (a half-finished or newer release) shows up as HTML under a script's name — the content type
 * is the only thing that gives it away.
 */
async function keepBuild() {
  const fetched = await Promise.all(
    FILES.map(async (path) => {
      // `no-cache`: ask the server, not the browser's own HTTP cache, which may hold an old copy.
      const response = await fetch(path, { cache: 'no-cache' });
      if (!belongs(response, path)) throw new Error(`${path} is not part of this build`);
      return [path, response];
    }),
  );
  const cache = await caches.open(CACHE);
  try {
    await Promise.all(fetched.map(([path, response]) => cache.put(path, response)));
  } catch (error) {
    await caches.delete(CACHE);
    throw error;
  }
}

function belongs(response, path) {
  // A redirected response cannot answer a navigation, so it is never kept.
  if (response.status !== 200 || response.redirected) return false;
  const isPage = (response.headers.get('content-type') ?? '').startsWith('text/html');
  return path === PAGE ? isPage : !isPage;
}

/** This worker is in charge now, so no page is running any other build: drop their copies. */
async function dropOtherBuilds() {
  for (const name of await caches.keys()) {
    if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
  }
}

/**
 * The kept build can vanish while the worker lives on (the browser or the person clears site
 * data), and nothing else would bring it back before the next release.
 */
async function keepBuildIfLost() {
  if (await kept(PAGE)) return;
  try {
    await keepBuild();
  } catch {
    // Offline, or the server has moved on to a newer build: nothing kept, rather than a mix.
  }
}

/** This build's kept copy of `path`. (`caches.match` with a name does not create the cache.) */
function kept(path) {
  return caches.match(path, { cacheName: CACHE, ignoreVary: true });
}

/** The network's answer, unless it fails, errors or dawdles while a kept copy is at hand. */
async function networkFirst(request, path) {
  const answer = fetch(request).then(
    // A redirect on a navigation arrives opaque; the browser has to follow it itself.
    (response) => ({ response, good: response.ok || response.type === 'opaqueredirect' }),
    () => ({ response: Response.error(), good: false }),
  );
  const first = await Promise.race([answer, patience()]);
  if (first?.good) return first.response;
  // Nothing kept: whatever the network says, however late.
  return (await kept(path)) ?? (await answer).response;
}

function patience() {
  return new Promise((resolve) => setTimeout(resolve, PATIENCE_MS));
}

/**
 * Looks through every kept build, not only this one. A page loaded from the network by a newer
 * build still runs under this worker until its tabs close, and the files it asks for are
 * already kept by the newer worker waiting behind it.
 */
async function cacheFirst(request, path) {
  return (await caches.match(path, { ignoreVary: true })) ?? fetch(request);
}
