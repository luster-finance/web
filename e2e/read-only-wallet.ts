// A Wallet Standard wallet that connects without Privy and refuses to sign. Its address owns nothing.
import type { Page } from "@playwright/test"
import type { WalletEventsWindow, WindowAppReadyEventAPI } from "@wallet-standard/base"

export const firstWallet = "11111111111111111111111111111111"

export async function useTestWallet(page: Page) {
  await page.addInitScript((first) => {
    sessionStorage.setItem("shell-test-wallet", first)
    const wallet = {
      version: "1.0.0",
      name: "Read-only test wallet",
      icon: "data:image/svg+xml,<svg/>",
      chains: ["solana:devnet"],
      accounts: [],
      features: {
        "standard:connect": {
          version: "1.0.0",
          connect: async () => {
            const chain = sessionStorage.getItem("shell-test-chain") ?? "solana:devnet"
            sessionStorage.setItem("shell-test-connected", chain)
            return {
              accounts: [{ address: sessionStorage.getItem("shell-test-wallet"), chains: [chain] }],
            }
          },
        },
        "solana:signTransaction": {
          version: "1.0.0",
          signTransaction: () => {
            throw new Error("Read-only wallet")
          },
        },
      },
    }
    const register = (api: WindowAppReadyEventAPI) =>
      api.register(wallet as unknown as Parameters<typeof api.register>[0])
    ;(window as unknown as WalletEventsWindow).addEventListener(
      "wallet-standard:app-ready",
      (event) => register(event.detail),
    )
    window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }))
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text: string) => {
          sessionStorage.setItem("shell-test-copy", text)
        },
      },
    })
  }, firstWallet)
}
