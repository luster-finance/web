import config from "./contracts/clusters.json" with { type: "json" }

// The cluster the browser talks to. Production is Solana Devnet. `VITE_SOLANA_RPC` (build time, local runs only)
// points the page at a local validator started by scripts/localnet.ts; its genesis hash differs on every start,
// so it is not checked.
const override: string | undefined = import.meta.env.VITE_SOLANA_RPC || undefined
export const chain = {
  rpc: override ?? config.devnet.rpc,
  genesisHash: override ? null : config.devnet.genesisHash,
  local: !!override,
}
export const explorerUrl = (kind: "address" | "tx", value: string) =>
  `https://explorer.solana.com/${kind}/${encodeURIComponent(value)}?cluster=` +
  (chain.local ? `custom&customUrl=${encodeURIComponent(chain.rpc)}` : "devnet")
