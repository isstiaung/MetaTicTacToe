import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { offline } from './offline/plugin.ts';

// The shared packages are plain TS source (no build step). We alias their
// package names straight to their source entry points and allow Vite's dev
// server to read files from the monorepo root so it can serve them.
export default defineConfig({
  // MTTT_OFFLINE=off builds the app without offline support and withdraws it from browsers
  // that already have it (see DEPLOY.md).
  plugins: [react(), offline({ enabled: process.env.MTTT_OFFLINE !== 'off' })],
  resolve: {
    alias: {
      '@mtt/engine': path.resolve(import.meta.dirname, '../packages/engine/src/index.ts'),
      '@mtt/theme': path.resolve(import.meta.dirname, '../packages/theme/src/index.ts'),
      '@mtt/protocol': path.resolve(import.meta.dirname, '../packages/protocol/src/index.ts'),
      '@mtt/client': path.resolve(import.meta.dirname, '../packages/client/src/index.ts'),
    },
  },
  server: {
    fs: {
      allow: [path.resolve(import.meta.dirname, '..')],
    },
  },
});
