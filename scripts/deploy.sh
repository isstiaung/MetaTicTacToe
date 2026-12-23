#!/usr/bin/env bash
# Deploy to production from this checkout. Nothing deploys from a branch: this is the only way
# a change reaches the two Cloudflare Workers. See DEPLOY.md.
#
#   npm run deploy                 both workers
#   npm run deploy -- server       the game server only
#   npm run deploy -- web          the web app only
#   npm run deploy -- --dry-run    build and bundle, upload nothing (combine with either)
set -euo pipefail
cd "$(dirname "$0")/.."

die() { echo "deploy: $*" >&2; exit 1; }

target=all
dry_run=''
for arg in "$@"; do
  case "$arg" in
    all | server | web) target=$arg ;;
    --dry-run) dry_run='--dry-run' ;;
    *) die "unknown argument '$arg' (use: server, web, --dry-run)" ;;
  esac
done

# What is live is always a commit on main that has been through a pull request and its checks.
git fetch --quiet origin main
[[ "$(git rev-parse --abbrev-ref HEAD)" == main ]] || die "not on main"
[[ -z "$(git status --porcelain)" ]] || die "the checkout has uncommitted or untracked changes"
[[ "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || die "main is not at origin/main"

if [[ $target != server ]]; then
  # Vite inlines these at build time. Without them the site would ship pointing at a local game
  # server, with the always-pass Turnstile test key.
  env_file=web/.env.production.local
  for name in VITE_PARTYKIT_HOST VITE_TURNSTILE_SITE_KEY; do
    grep -q "^$name=." "$env_file" 2>/dev/null || die "$name is not set in $env_file (see web/.env.example)"
  done
fi

# The same gate for every deploy: a failing test or type error ships nothing.
npm test
npm run typecheck

if [[ $target != web ]]; then
  npx wrangler deploy --config packages/party/wrangler.jsonc $dry_run
fi

if [[ $target != server ]]; then
  npm run build --prefix web
  npx wrangler deploy --config web/wrangler.jsonc $dry_run
fi

echo "deploy: ${dry_run:+dry run of }$target at $(git rev-parse --short HEAD) done"
