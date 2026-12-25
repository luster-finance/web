import { onSession } from "./privy"

type WalletScope = { address: string; user: string | null }
let active: WalletScope | null = null

onSession(({ authenticated, wallet, user }) => {
  const account = wallet.account
  if (!authenticated || !account) active = null
  else if (active?.address !== account.address || active.user !== (user?.id ?? null))
    active = { address: account.address, user: user?.id ?? null }
})

export const walletScope = () => active
