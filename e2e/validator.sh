#!/usr/bin/env bash
# Starts a throwaway local validator with the contracts gacha program at the configured program ID.
# Usage: e2e/validator.sh <path to luster_gacha.so built from luster-finance/contracts>
set -euo pipefail
so=${1:?path to luster_gacha.so}
ledger=$(mktemp -d)
program=$(bun -p "(await Bun.file('src/contracts/clusters.json').json()).testnet.programId")
exec solana-test-validator --quiet --reset --ledger "$ledger" --rpc-port 18899 --faucet-port 18901 --bpf-program "$program" "$so"
