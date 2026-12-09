// Injects a Wallet Standard wallet backed by a test keypair held by the test runner.
import type { Page } from "@playwright/test"
import type { WalletEventsWindow, WindowAppReadyEventAPI, Wallet } from "@wallet-standard/base"
declare global {
  interface Window {
    __lusterTestSign(base64: string): Promise<string>
  }
}
import { type Keypair, Transaction } from "@solana/web3.js"

export async function injectWallet(
  page: Page,
  key: Keypair,
  { beforeSign }: { beforeSign?: () => void | Promise<void> } = {},
) {
  await page.exposeFunction("__lusterTestSign", async (base64: string) => {
    if (beforeSign) await beforeSign()
    const tx = Transaction.from(Buffer.from(base64, "base64"))
    tx.partialSign(key)
    return tx.serialize({ requireAllSignatures: false }).toString("base64")
  })
  await page.addInitScript(
    ({ address, bytes }) => {
      const chains = ["solana:testnet", "solana:devnet"] as const
      const accounts = [
        {
          address,
          publicKey: new Uint8Array(bytes),
          chains,
          features: ["solana:signTransaction"] as const,
        },
      ]
      const toB64 = (u8: Uint8Array) => btoa(Array.from(u8, (c) => String.fromCharCode(c)).join(""))
      const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
      const wallet = {
        version: "1.0.0",
        name: "Luster Test Wallet",
        chains,
        accounts,
        icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=",
        features: {
          "standard:connect": { version: "1.0.0", connect: async () => ({ accounts }) },
          "standard:events": { version: "1.0.0", on: () => () => {} },
          "solana:signTransaction": {
            version: "1.0.0",
            supportedTransactionVersions: ["legacy"],
            signTransaction: (...inputs: { transaction: Uint8Array }[]) =>
              Promise.all(
                inputs.map(async (input) => ({
                  signedTransaction: fromB64(
                    await window.__lusterTestSign(toB64(input.transaction)),
                  ),
                })),
              ),
          },
        },
      } satisfies Wallet
      const register = (api: WindowAppReadyEventAPI) => api.register(wallet)
      ;(window as unknown as WalletEventsWindow).addEventListener(
        "wallet-standard:app-ready",
        (event) => register(event.detail),
      )
      window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }))
    },
    { address: key.publicKey.toBase58(), bytes: [...key.publicKey.toBytes()] },
  )
}
