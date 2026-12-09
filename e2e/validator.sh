#!/usr/bin/env bash
# Runs a throwaway local validator with the contracts gacha program at the configured program ID,
# and removes its ledger when it stops. Usage: e2e/validator.sh <path to luster_gacha.so>
set -euo pipefail
so=${1:?path to luster_gacha.so}
ledger=$(mktemp -d)
program=$(bun -p "(await Bun.file('src/contracts/clusters.json').json()).testnet.programId")
solana-test-validator --quiet --reset --ledger "$ledger" --rpc-port 18899 --faucet-port 18901 --bpf-program "$program" "$so" &
pid=$!
trap 'kill $pid 2>/dev/null || true; wait $pid 2>/dev/null || true; rm -rf "$ledger"' EXIT INT TERM
wait $pid
