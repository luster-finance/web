#!/usr/bin/env bash
# Runs the local e2e suite once per browser project, each on a fresh validator.
# Usage: e2e/run-local.sh <path to luster_gacha.so>
set -euo pipefail
so=${1:?path to luster_gacha.so}
rpc=http://127.0.0.1:18899
log=$(mktemp)
stop() { [[ -n ${pid:-} ]] && { kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; }; pid=; }
trap 'stop; rm -f "$log"' EXIT INT TERM
for project in desktop-chromium mobile-webkit; do
  if solana -u "$rpc" cluster-version >/dev/null 2>&1; then echo "Port 18899 is already in use; stop that validator first." >&2; exit 1; fi
  e2e/validator.sh "$so" >"$log" 2>&1 &
  pid=$!
  for ((i = 0; ; i++)); do
    solana -u "$rpc" cluster-version >/dev/null 2>&1 && break
    if ! kill -0 "$pid" 2>/dev/null || ((i >= 60)); then echo "Validator did not start:" >&2; cat "$log" >&2; exit 1; fi
    sleep 1
  done
  bunx playwright test --project="$project" gacha.local
  stop
done
