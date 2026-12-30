import { isAddress } from "@solana/addresses"

import type { Session } from "../privy"
import { isEmbeddedClient } from "../wallet-access"

const phantom = {
  instructions:
    "In Phantom, open Settings → Developer Settings, turn on Testnet Mode, then choose Solana Devnet.",
  url: "https://help.phantom.com/articles/view-testnets-in-phantom-5997313271699",
} as const
const solflare = {
  instructions: "In Solflare, open Settings → Network and choose Devnet.",
  url: "https://help.solflare.com/en/articles/6328814-differences-between-mainnet-devnet-and-testnet-and-how-to-switch-between-on-solflare",
} as const

function walletGuide(client: string | undefined) {
  if (client === "phantom") return phantom
  if (client === "solflare") return solflare
}

type ExternalGuide = ReturnType<typeof walletGuide>
export type DepositTarget =
  | { kind: "unresolved" }
  | { kind: "embedded"; address: string }
  | { kind: "external-unconfirmed"; guide: ExternalGuide }
  // A live external signer allows a site-side Devnet balance read. It gives no proof of the app's network.
  | { kind: "external-connected"; balanceAddress: string; label: string; guide: ExternalGuide }

export function depositTarget(
  { ready, authenticated, wallet }: Session,
  scopedAddress: string | undefined,
): DepositTarget {
  const account = wallet.account
  if (!ready || !authenticated || !account || account.address !== scopedAddress)
    return { kind: "unresolved" }
  const { address, client } = account
  const signerMatches = wallet.kind === "connected" && wallet.signer.address === address
  if (isEmbeddedClient(client)) {
    if (wallet.kind === "connecting" || !isAddress(address) || (wallet.signer && !signerMatches))
      return { kind: "unresolved" }
    return { kind: "embedded", address }
  }
  if (!signerMatches || !isAddress(address))
    return { kind: "external-unconfirmed", guide: walletGuide(client) }
  const label = wallet.signer.label
  return {
    kind: "external-connected",
    balanceAddress: address,
    label,
    guide: walletGuide(label.toLowerCase()),
  }
}
