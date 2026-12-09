#!/usr/bin/env bash
# Runs the local e2e suite once per browser project, each on a fresh validator.
# Usage: e2e/run-local.sh <path to luster_gacha.so>
set -euo pipefail
so=${1:?path to luster_gacha.so}
for project in desktop-chromium mobile-webkit; do
  e2e/validator.sh "$so" >/dev/null 2>&1 &
  pid=$!
  trap 'kill $pid 2>/dev/null || true' EXIT
  until solana -u http://127.0.0.1:18899 cluster-version >/dev/null 2>&1; do sleep 1; done
  bunx playwright test --project="$project" gacha.local
  kill $pid; wait $pid 2>/dev/null || true
done
