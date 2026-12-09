import { SOL_MINT } from "./quote.ts"

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"

// Tokens a buyer can choose. Prices and liquidity always come from CoinGecko's Solana mainnet data
// (`mint` + `coingeckoId`). Devnet has no real tokens, so only those with a `devnet` entry can actually be
// paid there; the rest show the mainnet quote and liquidity check only.
export const tokens = [
  {
    id: "sol",
    symbol: "SOL",
    name: "Solana",
    coingeckoId: "solana",
    mint: SOL_MINT,
    decimals: 9,
    devnet: { mint: SOL_MINT, native: true },
  },
  {
    id: "usdc",
    symbol: "USDC",
    name: "USD Coin",
    coingeckoId: "usd-coin",
    mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    decimals: 6,
    // Circle's Devnet USDC (faucet.circle.com).
    devnet: { mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", tokenProgram: TOKEN_PROGRAM },
  },
  {
    id: "jup",
    symbol: "JUP",
    name: "Jupiter",
    coingeckoId: "jupiter-exchange-solana",
    mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    decimals: 6,
    devnet: null,
  },
  {
    id: "bonk",
    symbol: "BONK",
    name: "Bonk",
    coingeckoId: "bonk",
    mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    decimals: 5,
    devnet: null,
  },
  {
    id: "wif",
    symbol: "WIF",
    name: "dogwifhat",
    coingeckoId: "dogwifcoin",
    mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
    decimals: 6,
    devnet: null,
  },
]

export const tokenById = (id: unknown) => tokens.find((token) => token.id === id)
