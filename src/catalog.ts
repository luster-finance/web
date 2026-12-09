import config from "./contracts/clusters.json" with { type: "json" }

export const coins = [
  {
    id: "owl",
    number: "01",
    name: "梟の銀貨",
    english: "The Owl",
    theme: "silver",
    motif: "フクロウとオリーブ",
    material: "銀色",
    first: 1,
    last: 11,
    description:
      "大きな瞳のフクロウと、小さなオリーブの葉。古代ギリシャの銀貨をモチーフにした架空の見本です。",
  },
  {
    id: "aureus",
    number: "02",
    name: "月桂冠の金貨",
    english: "The Laureate",
    theme: "gold",
    motif: "月桂冠と横顔",
    material: "金色",
    first: 12,
    last: 22,
    description:
      "月桂冠を戴く横顔を、金色の地に浮かべた図案。古代ローマの肖像貨をモチーフにした架空の見本です。",
  },
  {
    id: "kanei",
    number: "03",
    name: "方孔の銅貨",
    english: "The Square Cash",
    theme: "copper",
    motif: "四角い孔と文字",
    material: "銅色",
    first: 23,
    last: 32,
    description: "円形の輪郭と、中央を貫く四角い孔。日本の銭貨をモチーフにした架空の見本です。",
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
