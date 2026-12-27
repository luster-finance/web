/** An address the authenticated user has registered. Reads do not need a live connection. */
export type DisplayWallet = { address: string; label: string; client?: string }
export type LinkedWallet = DisplayWallet & {
  client: string | undefined
  verifiedAt: number | undefined
  index?: number
}

/** Privy names the wallets it holds for the buyer `privy` or `privy-v2`. Every other client is external. */
export const isEmbeddedClient = (client: string | undefined) =>
  client === "privy" || client === "privy-v2"

/** A wallet currently available to the signer in this document. */
export type ConnectedWallet = DisplayWallet & { connected: true; chains?: readonly string[] }

export type WalletAccess =
  | { kind: "none" | "creating" | "unselected"; account: null; signer: null }
  | { kind: "disconnected"; account: DisplayWallet; signer: null; mismatch?: true }
  | { kind: "connecting"; account: DisplayWallet | null; signer: null }
  | { kind: "connected"; account: DisplayWallet; signer: ConnectedWallet }

export const noWallet = { kind: "none", account: null, signer: null } as const

/** The external wallet returned no transaction after it was asked to sign. */
export type WalletSignature = Uint8Array | "walletDidNotSign"

export type WalletConnection = "connected" | "cancelled" | "unavailable" | "mismatch"

export function walletAccess(
  linked: readonly LinkedWallet[],
  connected: readonly ConnectedWallet[],
  preferred: string | null,
  connecting: boolean,
  loginAddress: string | null = null,
): WalletAccess {
  const embedded = linked
    .filter((wallet) => isEmbeddedClient(wallet.client))
    // A buyer who already has a `privy` wallet keeps it when a `privy-v2` one is linked too.
    .sort(
      (a, b) =>
        Number(a.client !== "privy") - Number(b.client !== "privy") ||
        (a.index ?? 0) - (b.index ?? 0),
    )[0]
  // Without an embedded wallet, the linked accounts alone decide, and the buyer chooses between unclear ones.
  const account =
    embedded && loginAddress
      ? (linked.find(
          (wallet) => !isEmbeddedClient(wallet.client) && wallet.address === loginAddress,
        ) ?? null)
      : (embedded ??
        (linked.length === 1 ? linked[0] : linked.find((wallet) => wallet.address === preferred)) ??
        null)
  const signer = account && connected.find((wallet) => wallet.address === account.address)
  if (account && signer) return { kind: "connected", account, signer }
  if (connecting) return { kind: "connecting", account, signer: null }
  if (account) {
    const mismatch =
      !isEmbeddedClient(account.client) &&
      connected.some(
        (other) =>
          !linked.some(
            (wallet) => wallet.address === other.address && isEmbeddedClient(wallet.client),
          ),
      )
    return { kind: "disconnected", account, signer: null, ...(mismatch && { mismatch: true }) }
  }
  return { kind: linked.length ? "unselected" : "creating", account: null, signer: null }
}

// The kinds of linked account in Privy 3.53.0 that carry no wallet. `smart_wallet`, `cross_app` (another app's
// wallets), `farcaster` (its owner's address) and `authorization_key` are left out, as is any kind added later.
const withoutWallet = new Set([
  "email",
  "phone",
  "passkey",
  "telegram",
  "custom_auth",
  "google_oauth",
  "twitter_oauth",
  "discord_oauth",
  "github_oauth",
  "spotify_oauth",
  "instagram_oauth",
  "tiktok_oauth",
  "line_oauth",
  "twitch_oauth",
  "linkedin_oauth",
  "apple_oauth",
])

/** Whether every wallet linked to the buyer is one this site made. An unknown account counts as another wallet. */
export function onlyEmbeddedWallets(
  accounts: readonly { type: string; walletClientType?: string }[],
) {
  return accounts.every(({ type, walletClientType }) =>
    type === "wallet" ? isEmbeddedClient(walletClientType) : withoutWallet.has(type),
  )
}

/** A fresh SIWS completion can remember a wallet only when the SDK evidence agrees. */
export function confirmedLoginWallet(
  linked: readonly LinkedWallet[],
  connected: readonly { address: string }[],
  loginAddress: string,
) {
  const external = linked.filter((wallet) => !isEmbeddedClient(wallet.client))
  const candidate = external.find((wallet) => wallet.address === loginAddress)
  const checked = candidate?.verifiedAt
  if (
    checked !== undefined &&
    external.every(
      (wallet) =>
        wallet === candidate || (wallet.verifiedAt !== undefined && wallet.verifiedAt < checked),
    ) &&
    connected.some((wallet) => wallet.address === loginAddress)
  )
    return loginAddress
  return null
}

export function connectedWallet(
  address: string,
  label: string,
  chains?: readonly string[],
): ConnectedWallet {
  return { address, label, connected: true, ...(chains && { chains }) }
}
