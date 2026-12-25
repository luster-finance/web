// Injects a Wallet Standard wallet. Its key stays in the test runner, or in another program.
import { ed25519 } from "@noble/curves/ed25519"
import type { Page } from "@playwright/test"
import type { WalletEventsWindow, WindowAppReadyEventAPI, Wallet } from "@wallet-standard/base"
declare global {
  interface Window {
    __lusterTestSignMessage(base64: string): Promise<string>
    __lusterTestSign(base64: string): Promise<string>
  }
}
import { type Keypair, type PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js"

/** A key the test made, or a public address whose signatures come from somewhere else, in base64. */
type Signer = Keypair | { publicKey: PublicKey; sign: (unsigned: string) => Promise<string> }

export async function injectWallet(
  page: Page,
  key: Signer,
  {
    beforeSign,
    augment,
  }: {
    beforeSign?: (transaction: Uint8Array) => void | Promise<void>
    augment?: (transaction: Transaction) => void
  } = {},
) {
  await page.exposeFunction("__lusterTestSign", async (base64: string) => {
    if ("sign" in key) return key.sign(base64)
    const bytes = Buffer.from(base64, "base64")
    if (beforeSign) await beforeSign(bytes)
    if (augment) {
      const tx = Transaction.from(bytes)
      augment(tx)
      tx.sign(key)
      return tx.serialize().toString("base64")
    }
    try {
      const tx = Transaction.from(bytes)
      tx.partialSign(key)
      return tx.serialize({ requireAllSignatures: false }).toString("base64")
    } catch {
      const tx = VersionedTransaction.deserialize(bytes)
      tx.sign([key])
      return Buffer.from(tx.serialize()).toString("base64")
    }
  })
  await page.exposeFunction("__lusterTestSignMessage", (base64: string) => {
    if ("sign" in key) throw new Error("This wallet signs transactions only")
    return Buffer.from(
      ed25519.sign(Buffer.from(base64, "base64"), key.secretKey.slice(0, 32)),
    ).toString("base64")
  })
  await page.addInitScript(
    ({ address, bytes }) => {
      const chains = ["solana:testnet", "solana:devnet"] as const
      const accounts = [
        {
          address,
          publicKey: new Uint8Array(bytes),
          chains,
          features: ["solana:signTransaction", "solana:signMessage"] as const,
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
          "solana:signMessage": {
            version: "1.0.0",
            signMessage: (...inputs: { message: Uint8Array }[]) =>
              Promise.all(
                inputs.map(async ({ message }) => ({
                  signedMessage: message,
                  signature: fromB64(await window.__lusterTestSignMessage(toB64(message))),
                })),
              ),
          },
          "solana:signTransaction": {
            version: "1.0.0",
            supportedTransactionVersions: ["legacy", 0],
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
