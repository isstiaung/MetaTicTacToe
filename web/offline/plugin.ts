// SPDX-License-Identifier: MIT

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Built files the app does not need in order to run: left to the network, never kept. */
const NOT_KEPT = new Set(['sw.js', 'robots.txt', 'sitemap.xml', 'og.png']);

export interface Build {
  /** Changes whenever any kept file changes, so the worker's bytes change and browsers update. */
  version: string;
  /** Paths as the browser asks for them; the page is `/`. */
  files: string[];
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .sort();
}

/** What a finished build in `outDir` consists of. */
export function describeBuild(outDir: string): Build {
  const hash = createHash('sha256');
  const files: string[] = [];
  for (const file of listFiles(outDir)) {
    if (NOT_KEPT.has(file) || file.endsWith('.map')) continue;
    hash.update(file).update('\0').update(readFileSync(path.join(outDir, file))).update('\0');
    // Kept as `/`, not `/index.html`: hosts redirect the latter, and a redirected response
    // cannot answer a navigation.
    files.push(file === 'index.html' ? '/' : `/${file}`);
  }
  return { version: hash.digest('hex').slice(0, 16), files };
}

function fill(source: string, placeholder: string, value: unknown): string {
  if (source.split(placeholder).length !== 2) {
    throw new Error(`offline/sw.js must contain ${placeholder} exactly once`);
  }
  return source.replace(placeholder, () => JSON.stringify(value));
}

/** Write `/sw.js` into a finished build: the worker for that build, or the one that retires it. */
export function writeServiceWorker(outDir: string, enabled = true): void {
  let source = readFileSync(path.join(HERE, enabled ? 'sw.js' : 'retire.js'), 'utf8');
  if (enabled) {
    const build = describeBuild(outDir);
    source = fill(fill(source, "'__VERSION__'", build.version), "['__FILES__']", build.files);
  }
  writeFileSync(path.join(outDir, 'sw.js'), source);
}

/**
 * Offline support for the built app (`src/offline.ts` registers the worker). With
 * `enabled: false` the build withdraws it instead — see `retire.js`. The dev server gets neither.
 */
export function offline({ enabled }: { enabled: boolean }): Plugin {
  let outDir = '';
  let building = false;
  return {
    name: 'mtt-offline',
    config: (_config, { command }) => ({
      define: { __OFFLINE__: JSON.stringify(enabled && command === 'build') },
    }),
    configResolved(config) {
      building = config.command === 'build';
      outDir = path.resolve(config.root, config.build.outDir);
    },
    // After everything, `public/` included, is in place.
    closeBundle() {
      if (building) writeServiceWorker(outDir, enabled);
    },
  };
}
