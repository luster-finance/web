// Browser client of the marketplace reads (/api/market/*, served by worker/market/api.ts).
import { get } from "../inventory/api.ts"
import type { CoinMarket, MarketOverview, WalletMarket } from "./types"

export const overview = () => get<MarketOverview>("/api/market/overview")
export const coinMarket = (serial: number) => get<CoinMarket>(`/api/market/coins/${serial}`)
export const walletMarket = (wallet: string) =>
  get<WalletMarket>(`/api/market/users/${encodeURIComponent(wallet)}`)
