#!/bin/bash
set -euo pipefail
out=/evidence
cd "/evidence/$1-work"
sha256sum bun.lock /opt/luster/bun.lock
node -v
bun -v
uname -m
bun run build > "$out/$1-build.log" 2>&1
node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 5179 > "$out/$1-server.log" 2>&1 & worker=$!
trap 'kill "$worker" 2>/dev/null || true' EXIT
for i in {1..30};do curl --max-time 2 -fsS http://127.0.0.1:5179/api/pay/config -o /dev/null 2>/dev/null && break; sleep 1;done
curl --max-time 3 -fsS http://127.0.0.1:5179/api/pay/config -o /dev/null
BASE_URL=http://127.0.0.1:5179 PLAYWRIGHT_JSON_OUTPUT_FILE="$out/$1.json" bun run test:e2e --workers=1 --reporter=line,json --output="$out/$1-traces" > "$out/$1.log" 2>&1
