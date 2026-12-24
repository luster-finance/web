import { getWallets } from "@wallet-standard/app"
import type { Wallet } from "@wallet-standard/base"
import { useSyncExternalStore } from "react"

type StandardWallets = { address: string; standardWallet: Wallet }[]
const registry = getWallets()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const scan = (): StandardWallets =>
  registry
    .get()
    .flatMap((wallet) =>
      wallet.accounts.map((account) => ({ address: account.address, standardWallet: wallet })),
    )
let wallets = scan()
function update() {
  wallets = scan()
  listeners.forEach((listener) => listener())
}
for (const wallet of registry.get()) {
  const events = wallet.features["standard:events"] as {
    on(event: "change", listener: () => void): () => void
  }
  events?.on("change", update)
}

export const toSolanaWalletConnectors = () => ({})
export function useWallets() {
  return { wallets: useSyncExternalStore(subscribe, () => wallets), ready: true }
}
export function useSignTransaction() {
  return {
    signTransaction({
      wallet,
      transaction,
    }: {
      wallet: StandardWallets[number]
      transaction: Uint8Array
    }) {
      const feature = wallet.standardWallet.features["solana:signTransaction"] as {
        signTransaction(input: { transaction: Uint8Array }): Promise<never>
      }
      return feature.signTransaction({ transaction })
    },
  }
}
