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

type Child = string | Node | null | false | undefined
type Props<K extends keyof HTMLElementTagNameMap> = Omit<
  Partial<HTMLElementTagNameMap[K]>,
  "style" | "ariaValueMin" | "ariaValueMax" | "ariaValueNow"
> & { style?: string; ariaValueMin?: number; ariaValueMax?: number; ariaValueNow?: number }
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props<K>,
  ...children: (Child | Child[])[]
) {
  const node = document.createElement(tag)
  Object.assign(node, props)
  node.append(...children.flat().filter((c) => c !== null && c !== false && c !== undefined))
  return node
}
export const short = (value: string) => value.slice(0, 4) + "…" + value.slice(-4)
export const ext = (href: string, text: string) =>
  h(
    "a",
    { href, target: "_blank", rel: "noopener noreferrer", className: "ext" },
    text,
    h("span", { ariaHidden: "true" }, " ↗"),
  )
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
