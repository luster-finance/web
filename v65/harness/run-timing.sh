#!/bin/bash
set -eu
d=/Users/asumayamada/orca/artifacts/lus-128-menu-blur/v65
cd "$d"
node harness/official-host.mjs > quiet/bridge.log 2>&1 &
bridge=$!
python3 harness/watch-load.py quiet/host-load.ndjson quiet/finished &
monitor=$!
trap 'touch quiet/finished; kill "$bridge" 2>/dev/null || true; wait "$monitor" || true' EXIT
while [[ ! -s regression/after.json || ! -s deep-after.exit ]]; do sleep 3; done
while (( $(date +%s) < $(date -j -f '%Y-%m-%d %H:%M:%S' '2026-12-19 12:15:00' +%s) )); do sleep 3; done
ONE=400 node harness/official-trusted.mjs record quiet/record-400.json > quiet/measure.log 2>&1
for rtt in 0 150 400; do ONE="$rtt" TRACE=1 N=3 node harness/official-trusted-core.mjs record "diagnostic/tap-$rtt.json" > "diagnostic/$rtt.log" 2>&1; done
python3 harness/summary.py quiet/record-{0,150,400}.json quiet/clean-{0,150,400}.json > quiet/summary.tsv
touch quiet/success
