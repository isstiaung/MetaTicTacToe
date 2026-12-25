// SPDX-License-Identifier: MIT

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Register the service worker that keeps the app for use with no connection (`web/offline`).
 * Only production builds have one.
 *
 * On this machine it starts only at `/?offline`: a worker outlives the server that gave it out
 * and would go on answering for whatever project uses that port next.
 */
export function startOffline(): void {
  if (!__OFFLINE__) return;
  // Missing on plain http and in some private windows.
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker) return;
  if (LOCAL_HOSTS.includes(location.hostname) && !new URLSearchParams(location.search).has('offline')) {
    return;
  }
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // The app works without it.
    });
  });
}
