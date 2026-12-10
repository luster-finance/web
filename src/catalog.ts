import config from "./contracts/clusters.json" with { type: "json" }

export type Cluster = keyof typeof config
export const clusters = {
  devnet: { ...config.devnet, label: "Solana Devnet" },
  testnet: { ...config.testnet, label: "Solana Testnet" },
}

export function explorer(cluster: Cluster, kind: "address" | "tx", value: string) {
  if (!Object.hasOwn(clusters, cluster) || !["tx", "address"].includes(kind))
    throw new Error("Unknown explorer target")
  return `https://explorer.solana.com/${kind}/${encodeURIComponent(value)}?cluster=${cluster}`
}
