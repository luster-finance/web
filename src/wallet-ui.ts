import type { Wallet, WalletAccount, WalletWithFeatures } from "@wallet-standard/base"

import type { Cluster } from "./catalog"
export type { WalletAccount }
export type Chain = `solana:${Cluster}`
export type SigningWallet = WalletWithFeatures<{
  "standard:connect": { connect(): Promise<{ accounts: readonly WalletAccount[] }> }
  "solana:signTransaction": {
    signTransaction(input: {
      account: WalletAccount
      chain: Chain
      transaction: Uint8Array
    }): Promise<readonly { signedTransaction: Uint8Array }[]>
  }
}>
export function supported(wallet: Wallet, chain: Chain): wallet is SigningWallet {
  const connect = wallet.features["standard:connect"],
    sign = wallet.features["solana:signTransaction"]
  return (
    wallet.chains.includes(chain) &&
    !!connect &&
    typeof connect === "object" &&
    "connect" in connect &&
    typeof connect.connect === "function" &&
    !!sign &&
    typeof sign === "object" &&
    "signTransaction" in sign &&
    typeof sign.signTransaction === "function"
  )
}

export interface Slots {
  href: (path: string) => string
  machine: HTMLElement | null
  mine: HTMLElement | null
  lineup: HTMLElement | null
  ledger: HTMLElement | null
  coin: HTMLElement | null
}
export interface Notice {
  text: string
  tone?: string
  kind?: string | null
}
export type Sent = { sig: string; lastValidBlockHeight: number }
