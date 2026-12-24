import { getWallets } from "@wallet-standard/app"
import type { Wallet } from "@wallet-standard/base"
import { useEffect, useSyncExternalStore } from "react"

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
    .filter((wallet) => wallet.chains.some((chain) => chain.startsWith("solana:")))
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
window.addEventListener("wallet-test-signers-changed", update)
const ready = () => sessionStorage.getItem("wallet-test-signer-ready") !== "false"

export const toSolanaWalletConnectors = () => ({})
export function useWallets() {
  const connected = useSyncExternalStore(subscribe, () => wallets)
  const available = useSyncExternalStore(subscribe, ready)
  useEffect(() => {
    document.documentElement.dataset.walletTestSdk = available ? "ready" : "pending"
  }, [available])
  return { wallets: connected, ready: available }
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
