#!/bin/bash
# Build and deploy the Worker "doom" to Cloudflare from an environment whose proxy rewrites the Authorization header
# (the Claude Code cloud container). Anywhere else, `npm run cf:deploy` is enough.
#
# What it does: clean build (as Cloudflare would do it) -> check which static files Cloudflare does not have yet ->
# only if there are some: create the temporary relay Worker, upload them through it, delete it -> `wrangler deploy`.
#
# Usage, from the repository root:
#   CLOUDFLARE_ACCOUNT_ID=<account id> scripts/cloudflare/deploy.sh
# In the container the API token is injected by the proxy; elsewhere export CLOUDFLARE_API_TOKEN (and the relay is not needed).
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(pwd)
: "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"
export CLOUDFLARE_ACCOUNT_ID CLOUDFLARE_API_TOKEN="${CLOUDFLARE_API_TOKEN:-proxy-injected}"
export NODE_USE_ENV_PROXY=1 NODE_NO_WARNINGS=1 NEXT_TELEMETRY_DISABLED=1 CI=1
step() { echo; echo "==> $*"; }

# 1. Clean build: no .env.local, no reachable database (nothing is needed at build time).
step "build"
restore() { [ -f .env.local.off ] && mv .env.local.off .env.local || true; }
trap restore EXIT
[ -f .env.local ] && mv .env.local .env.local.off
(
  export DATABASE_URL='postgresql://nobody:nopass@127.0.0.1:9/none' DIRECT_URL='postgresql://nobody:nopass@127.0.0.1:9/none'
  unset KYC_ENCRYPTION_KEY SESSION_SECRET CRON_SECRET SUPABASE_SERVICE_ROLE_KEY BREVO_API_KEY APP_URL SUPABASE_URL
  npm run cf:build
)

# 2. Static files Cloudflare does not have yet.
step "static files"
[ -d scripts/cloudflare/node_modules ] || npm ci --prefix scripts/cloudflare --no-audit --no-fund
set +e
node scripts/cloudflare/seed-assets.mjs --dir .open-next/assets --script doom --check
code=$?
set -e
if [ "$code" -eq 10 ]; then
  step "relay (temporary)"
  STATE=$(mktemp -d); chmod 700 "$STATE"
  RELAY_NAME=doom-relay
  cleanup() { npx wrangler delete --name "$RELAY_NAME" --force >/dev/null 2>&1 || true; rm -rf "$STATE"; restore; }
  trap cleanup EXIT
  umask 077; openssl rand -hex 24 > "$STATE/secret"
  RELAY_CONFIG=scripts/cloudflare/relay/wrangler.jsonc
  npx wrangler deploy --config "$RELAY_CONFIG" --var "ACCOUNT_ID:$CLOUDFLARE_ACCOUNT_ID" | tee "$STATE/deploy.log"
  npx wrangler secret put RELAY_SECRET --config "$RELAY_CONFIG" < "$STATE/secret" >/dev/null
  RELAY_URL=$(grep -o 'https://[^ ]*workers.dev' "$STATE/deploy.log" | head -1)
  [ -n "$RELAY_URL" ] || { echo "relay address not found"; exit 1; }
  sleep 4
  CF_RELAY_URL="$RELAY_URL" CF_RELAY_SECRET_FILE="$STATE/secret" node scripts/cloudflare/seed-assets.mjs --dir .open-next/assets --script doom
  step "relay deleted"
  npx wrangler delete --name "$RELAY_NAME" --force >/dev/null 2>&1 || true
elif [ "$code" -ne 0 ]; then
  echo "seed check failed (exit $code)"; exit "$code"
fi

# 3. Deploy (assets are already in Cloudflare's store: "No updated asset files to upload").
step "deploy"
npx wrangler deploy
echo; echo "Done. Check: curl -s https://doom.<account subdomain>.workers.dev/api/health"
