import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeBuild, writeServiceWorker } from '../offline/plugin';
import type { Build } from '../offline/plugin';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(WEB, 'dist-e2e');
const PORT = 4174;
/** One origin for every build: a worker belongs to an origin, so a release has to arrive on it. */
export const ORIGIN = `http://127.0.0.1:${PORT}`;

export interface Release extends Build {
  dir: string;
}
export interface Builds {
  /** The app as built. */
  a: Release;
  /** A later release: the same app with every hashed file under a new name. */
  b: Release;
  /** Built with `MTTT_OFFLINE=off`: no worker registered, and `/sw.js` retires the old one. */
  off: string;
}

/** Build the real app (twice: with and without offline support) and derive a later release. */
export function makeBuilds(): Builds {
  rmSync(OUT, { recursive: true, force: true });
  const vite = (outDir: string, env: NodeJS.ProcessEnv = {}) =>
    execFileSync('npx', ['vite', 'build', '--outDir', outDir, '--logLevel', 'error'], {
      cwd: WEB,
      env: { ...process.env, ...env },
      stdio: 'inherit',
    });
  const [a, b, off] = ['a', 'b', 'off'].map((name) => path.join(OUT, name));
  vite(a, { MTTT_OFFLINE: '' });
  vite(off, { MTTT_OFFLINE: 'off' });

  cpSync(a, b, { recursive: true });
  const renamed = readdirSync(path.join(b, 'assets')).map((name) => [name, name.replace(/(\.\w+)$/, 'b$1')]);
  for (const [from, to] of renamed) renameSync(path.join(b, 'assets', from), path.join(b, 'assets', to));
  for (const file of ['index.html', ...renamed.map(([, to]) => `assets/${to}`)]) {
    let text = readFileSync(path.join(b, file), 'utf8');
    for (const [from, to] of renamed) text = text.split(from).join(to);
    writeFileSync(path.join(b, file), text);
  }
  writeServiceWorker(b);

  return { a: { dir: a, ...describeBuild(a) }, b: { dir: b, ...describeBuild(b) }, off };
}

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain',
  '.xml': 'application/xml',
};

/**
 * Stands in for the production host, with its one trap reproduced: a path that is not a file
 * is answered with the app's page and a 200. Tests change what it serves and how well.
 */
export interface Site {
  /** The build being served. */
  dir: string;
  /** `down` drops every connection; `failing` answers 503. */
  condition: 'up' | 'down' | 'failing';
  /** Hold the page back this long before answering. */
  pageDelayMs: number;
  /** Paths to treat as absent, as in a release that only half arrived. */
  missing: Set<string>;
  close(): Promise<void>;
}

export async function startSite(dir: string): Promise<Site> {
  const site: Site = {
    dir,
    condition: 'up',
    pageDelayMs: 0,
    missing: new Set(),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
  const server = http.createServer((req, res) => {
    if (site.condition === 'down') {
      req.socket.destroy();
      return;
    }
    if (site.condition === 'failing') {
      res.writeHead(503, { 'content-type': 'text/plain' }).end('unavailable');
      return;
    }
    const pathname = decodeURIComponent(new URL(req.url ?? '/', ORIGIN).pathname);
    const file = path.join(site.dir, pathname);
    const isFile =
      pathname !== '/' &&
      !site.missing.has(pathname) &&
      file.startsWith(site.dir + path.sep) &&
      existsSync(file) &&
      statSync(file).isFile();
    const target = isFile ? file : path.join(site.dir, 'index.html');
    const send = () => {
      res.writeHead(200, {
        'content-type': TYPES[path.extname(target)] ?? 'application/octet-stream',
        'cache-control': 'public, max-age=0, must-revalidate',
      });
      res.end(readFileSync(target));
    };
    if (!isFile && site.pageDelayMs > 0) setTimeout(send, site.pageDelayMs);
    else send();
  });
  server.keepAliveTimeout = 0;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', resolve);
  });
  return site;
}
