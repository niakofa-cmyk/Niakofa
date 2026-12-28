#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEMP_ROOT="$(mktemp -d /tmp/niakofa-cancellation-rematch.XXXXXX)"
chmod 700 "$TEMP_ROOT"

pick_loopback_port() {
  for _ in {1..40}; do
    local port
    port="$(shuf -i 20000-59000 -n 1)"
    if ! (echo >/dev/tcp/127.0.0.1/"$port") >/dev/null 2>&1; then
      printf '%s\n' "$port"
      return 0
    fi
  done
  echo "Could not reserve a loopback port for the disposable cancellation/rematch database." >&2
  return 1
}

export NIAKOFA_LOCAL_PGDATA="$TEMP_ROOT/postgres"
export NIAKOFA_LOCAL_PGSOCKET="$TEMP_ROOT/postgres-socket"
export NIAKOFA_LOCAL_PGLOG="$TEMP_ROOT/postgres.log"
export NIAKOFA_LOCAL_PGPORT="$(pick_loopback_port)"
export NIAKOFA_LOCAL_PGDATABASE="niakofa_cancellation_rematch_test_$$"

cleanup() {
  local pg_bin
  pg_bin="$(dirname "$(command -v pg_ctl)")"
  if [[ -d "$NIAKOFA_LOCAL_PGDATA" ]]; then
    "$pg_bin/pg_ctl" --pgdata="$NIAKOFA_LOCAL_PGDATA" --mode=fast --wait stop >/dev/null 2>&1 || true
  fi
  rm -rf -- "$TEMP_ROOT"
}
trap cleanup EXIT INT TERM

cd "$ROOT"
env -u MEDIA_PLATFORM_V21 bash scripts/start-local-postgres.sh bash -lc '
  set -e
  export CANCELLATION_REMATCH_RUNTIME_TEST_DATABASE_URL="$DATABASE_URL"
  node lib/db/scripts/run-migrations.mjs
  cd artifacts/api-server
  REQUEST_CANCELLATION_REMATCH_RUNTIME_TEST=1 \
  CANCELLATION_REMATCH_RUNTIME_TEST_DATABASE_URL="$CANCELLATION_REMATCH_RUNTIME_TEST_DATABASE_URL" \
  CANCELLATION_FEES_ENABLED=true \
  STRIPE_SECRET_KEY=sk_test_synthetic_cancellation_only \
  NODE_ENV=test \
  node --experimental-vm-modules node_modules/jest/bin/jest.js \
    --config ./jest.config.mjs --runInBand \
    src/__tests__/request-cancellation-rematch-runtime.integration.test.ts
'
