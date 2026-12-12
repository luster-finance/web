import { onSession } from "./privy"

type WalletScope = { address: string; user: string | null }
let active: WalletScope | null = null

onSession(({ authenticated, wallet, user }) => {
  if (!authenticated || !wallet) active = null
  else if (active?.address !== wallet.address || active.user !== (user?.id ?? null))
    active = { address: wallet.address, user: user?.id ?? null }
})

export const walletScope = () => active
