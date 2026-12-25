/** An address the authenticated user has registered. Reads do not need a live connection. */
export type DisplayWallet = { address: string; label: string }
export type LinkedWallet = DisplayWallet & {
  client: string | undefined
  verifiedAt: number | undefined
  index?: number
}

/** A wallet currently available to the signer in this document. */
export type ConnectedWallet = DisplayWallet & { connected: true }

export type WalletAccess =
  | { kind: "none" | "creating" | "unselected"; account: null; signer: null }
  | { kind: "disconnected"; account: DisplayWallet; signer: null }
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
    .filter((wallet) => wallet.client === "privy")
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))[0]
  // Without an embedded wallet, the linked accounts alone decide, and the buyer chooses between unclear ones.
  const account =
    embedded && loginAddress
      ? (linked.find((wallet) => wallet.client !== "privy" && wallet.address === loginAddress) ??
        null)
      : (embedded ??
        (linked.length === 1 ? linked[0] : linked.find((wallet) => wallet.address === preferred)) ??
        null)
  const signer = account && connected.find((wallet) => wallet.address === account.address)
  if (account && signer) return { kind: "connected", account, signer }
  if (connecting) return { kind: "connecting", account, signer: null }
  if (account) return { kind: "disconnected", account, signer: null }
  return { kind: linked.length ? "unselected" : "creating", account: null, signer: null }
}

/** What the linked accounts alone say about signing in by email. */
export type EmailSignIn = "only" | "one of several" | "none"

/** Privy's own wallets cannot sign a buyer in. Every other account counts as a way in, known or not. */
export function emailSignIn(
  accounts: readonly { type: string; walletClientType?: string }[],
): EmailSignIn {
  if (!accounts.some((account) => account.type === "email")) return "none"
  return accounts.every(
    (account) =>
      account.type === "email" ||
      (account.type === "wallet" && account.walletClientType === "privy"),
  )
    ? "only"
    : "one of several"
}

/** A fresh SIWS completion can remember a wallet only when the SDK evidence agrees. */
export function confirmedLoginWallet(
  linked: readonly LinkedWallet[],
  connected: readonly { address: string }[],
  loginAddress: string,
) {
  const external = linked.filter((wallet) => wallet.client !== "privy")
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

export function connectedWallet(address: string, label: string): ConnectedWallet {
  return { address, label, connected: true }
}
