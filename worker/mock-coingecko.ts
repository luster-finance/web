import type { tokens as allTokens } from "../src/pay/tokens"
// COINGECKO_PLAN=mock: fixed numbers for local development and the local e2e suite, never real prices.
// Every response built from it is labelled source: 'mock' and the page says so.
const MARKET: Record<string, { jpy: number; usd: number; change24h: number }> = {
  solana: { jpy: 24_000, usd: 160, change24h: 1.2 },
  "usd-coin": { jpy: 150, usd: 1, change24h: 0 },
  "jupiter-exchange-solana": { jpy: 90, usd: 0.6, change24h: -3.1 },
  bonk: { jpy: 0.003, usd: 0.00002, change24h: 18.4 },
  dogwifcoin: { jpy: 210, usd: 1.4, change24h: -6.2 },
}
const ONCHAIN: Record<string, { ratio: number; totalReserveUsd: number; volume24hUsd: number }> = {
  solana: { ratio: 1.001, totalReserveUsd: 1_900_000_000, volume24hUsd: 2_400_000_000 },
  "usd-coin": { ratio: 1, totalReserveUsd: 1_200_000_000, volume24hUsd: 1_800_000_000 },
  "jupiter-exchange-solana": {
    ratio: 0.998,
    totalReserveUsd: 31_000_000,
    volume24hUsd: 22_000_000,
  },
  bonk: { ratio: 1.004, totalReserveUsd: 180_000, volume24hUsd: 40_000 },
  dogwifcoin: { ratio: 1.08, totalReserveUsd: 9_000_000, volume24hUsd: 6_500_000 },
}

export function mockClient(tokens: typeof allTokens) {
  const byMint = (mint: string) => {
    const token = tokens.find((token) => token.mint === mint)
    if (!token) throw new Error("Unknown mint")
    return token
  }
  return {
    plan: "mock",
    async marketPrice(id: string) {
      return MARKET[id]
    },
    async onchainPrice(mint: string) {
      const id = byMint(mint).coingeckoId
      const { ratio, totalReserveUsd, volume24hUsd } = ONCHAIN[id]
      return { usd: MARKET[id].usd * ratio, totalReserveUsd, volume24hUsd }
    },
    async pools(mint: string) {
      const token = byMint(mint)
      const total = ONCHAIN[token.coingeckoId].totalReserveUsd
      return [0.55, 0.25, 0.1].map((share, i) => ({
        name: `${token.symbol} / ${i === 1 ? "SOL" : "USDC"}`,
        dex: ["Orca", "Raydium CLMM", "Meteora DLMM"][i],
        address: "",
        reserveUsd: total * share,
        volume24hUsd: ONCHAIN[token.coingeckoId].volume24hUsd * share,
        trades24h: 5_000,
      }))
    },
  }
}
