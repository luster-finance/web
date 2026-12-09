#!/usr/bin/env bash
# Runs a throwaway local validator with the contracts programs at their configured IDs, and removes its ledger when it stops.
# Usage: e2e/validator.sh <path to luster_gacha.so> [path to coin_draw.so]
# With coin_draw.so it also loads Metaplex Core, dumped once from Devnet into .cache/.
set -euo pipefail
so=${1:?path to luster_gacha.so}
nft=${2:-}
ledger=$(mktemp -d)
program=$(bun -p "(await Bun.file('src/contracts/clusters.json').json()).devnet.programId")
args=(--bpf-program "$program" "$so")
if [[ -n $nft ]]; then
  core=CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d
  [[ -f .cache/mpl_core.so ]] || { mkdir -p .cache; solana program dump -u devnet "$core" .cache/mpl_core.so >/dev/null; }
  coin=$(bun -p "(await Bun.file('src/contracts/idl/coin_draw.json').json()).address")
  args+=(--bpf-program "$core" .cache/mpl_core.so --bpf-program "$coin" "$nft")
fi
solana-test-validator --quiet --reset --ledger "$ledger" --rpc-port 18899 --faucet-port 18901 "${args[@]}" &
pid=$!
trap 'kill $pid 2>/dev/null || true; wait $pid 2>/dev/null || true; rm -rf "$ledger"' EXIT INT TERM
wait $pid
