// SPDX-License-Identifier: MIT
//
// The way out of offline support. A build made with MTTT_OFFLINE=off ships this as /sw.js in
// place of the real worker (and its page no longer registers one): it replaces the worker in
// every browser that has one, drops the kept builds, and removes itself. It answers no requests.
//
// It has to keep being deployed for as long as browsers with the old worker may come back.
// Deleting /sw.js would withdraw nothing: the host would answer with the app's page, the
// browser would refuse that as a script, and the old worker would stay. See DEPLOY.md.

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith('mttt-')) await caches.delete(name);
      }
      await self.registration.unregister();
    })(),
  );
});
