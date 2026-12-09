import config from "./contracts/clusters.json" with { type: "json" }

export const coins = [
  {
    id: "owl",
    number: "01",
    name: "The Owl",
    english: "The Owl",
    theme: "silver",
    motif: "Owl and olive sprig",
    material: "Silver",
    first: 1,
    last: 11,
    description:
      "A wide-eyed owl beside a small olive sprig. A fictional specimen inspired by ancient Greek silver.",
  },
  {
    id: "aureus",
    number: "02",
    name: "The Laureate",
    english: "The Laureate",
    theme: "gold",
    motif: "Laurel-crowned profile",
    material: "Gold",
    first: 12,
    last: 22,
    description:
      "A laurel-crowned profile on a gold field. A fictional specimen inspired by Roman portrait coins.",
  },
  {
    id: "kanei",
    number: "03",
    name: "The Square Cash",
    english: "The Square Cash",
    theme: "copper",
    motif: "Square hole and legend",
    material: "Copper",
    first: 23,
    last: 32,
    description:
      "A round outline pierced by a square hole. A fictional specimen inspired by Japanese cash coins.",
  },
]

// Ranges cover the contract's 32 coin numbers (tests check them against INVENTORY_SIZE).
// The contract assigns coin numbers 1..32; serial and design are this demo's fixed labels for them.
export type Coin = (typeof coins)[number]
export type Cluster = keyof typeof config
export const serialOf = (number: number) => "LUS-DEMO-" + String(number).padStart(3, "0")
export const coinOf = (number: number) =>
  coins.find((item) => number >= item.first && number <= item.last)

export const clusters = {
  devnet: { ...config.devnet, label: "Solana Devnet" },
  testnet: { ...config.testnet, label: "Solana Testnet" },
}

export function explorer(cluster: Cluster, kind: "address" | "tx", value: string) {
  if (!Object.hasOwn(clusters, cluster) || !["tx", "address"].includes(kind))
    throw new Error("Unknown explorer target")
  return `https://explorer.solana.com/${kind}/${encodeURIComponent(value)}?cluster=${cluster}`
}
