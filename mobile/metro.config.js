const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '..');

const config = getDefaultConfig(projectRoot);

// Watch the monorepo root so Metro can read + transpile the shared TS package
// sources (they live under `packages/*`, outside this app's folder).
config.watchFolders = [workspaceRoot];

// Resolve modules from the app first, then fall back to the workspace root.
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
];

// --- Shared source packages (@mtt/engine, @mtt/theme, @mtt/protocol, @mtt/client) ---
// These are plain TS source packages with no build step. This app is a
// STANDALONE Expo app (not a member of the root npm `workspaces` globs), so
// Expo roots Metro's file map / server at `mobile/` and scopes file access
// here. Two things make the shared sources consumable:
//
//   1) `scripts/link-shared.js` (run via `postinstall`) symlinks the packages
//      into `mobile/node_modules/@mtt/*`, so the bare `@mtt/*` specifiers
//      resolve from this app's own node_modules (inside the server root).
//   2) `watchFolders` above includes the monorepo root, so Metro crawls and
//      transpiles the real `packages/*/src/*.ts` targets with babel-preset-expo.
//
// `extraNodeModules` is a belt-and-suspenders alias to the package roots for
// tooling that walks the resolver map directly.
const shared = {
  '@mtt/engine': path.resolve(workspaceRoot, 'packages/engine'),
  '@mtt/theme': path.resolve(workspaceRoot, 'packages/theme'),
  '@mtt/protocol': path.resolve(workspaceRoot, 'packages/protocol'),
  '@mtt/client': path.resolve(workspaceRoot, 'packages/client'),
};
config.resolver.extraNodeModules = shared;

// Package `exports` resolution stays ON: react-native itself needs it (it imports its own
// `react-native/react-private-interface` subpath). The shared packages are the one exception
// — they are TS source with no build step — so they are pointed straight at their entry file
// instead of being left to `main`/`exports`.
const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (shared[moduleName]) {
    return { type: 'sourceFile', filePath: path.join(shared[moduleName], 'src', 'index.ts') };
  }
  return (defaultResolveRequest ?? context.resolveRequest)(context, moduleName, platform);
};

module.exports = config;
