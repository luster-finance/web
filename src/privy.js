// Privy sign-in for the whole app. React runs only Privy's provider and modal; a bridge component copies
// Privy's state into a small store that the vanilla pages read, and exposes sign-in, sign-out and signing.
import { createElement as e, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { PrivyProvider, useLogin, usePrivy } from '@privy-io/react-auth'
import { toSolanaWalletConnectors, useSignTransaction, useWallets } from '@privy-io/react-auth/solana'
import { createSolanaRpc, createSolanaRpcSubscriptions } from '@solana/kit'

export const PRIVY_APP_ID = import.meta.env.VITE_PRIVY_APP_ID || 'cmxg0cqis00lw0gjtz1oy8b28'
export const CHAIN = 'solana:devnet'

const listeners = new Set()
let state = { ready: false, authenticated: false, user: null, wallet: null, wallets: [], error: null }
let actions = null

export const session = () => state
export function onSession(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener) }
function publish(next) {
  state = { ...state, ...next }
  for (const listener of listeners) listener(state)
}

// ?signer=injected bypasses Privy and signs with the browser's Wallet Standard wallet. It exists for
// automated Devnet runs with a dedicated test key and is labelled as such everywhere it shows.
const injected = new URLSearchParams(location.search).get('signer') === 'injected'

export const signIn = () => injected ? connectInjected() : actions ? actions.login() : Promise.reject(new Error('Sign-in is still loading.'))
export const signOut = () => {
  if (!injected) return actions?.logout()
  direct = null // a draw still waiting to sign must not sign with the signed-out account
  publish({ authenticated: false, wallet: null, wallets: [] })
}

// Signs a serialized transaction with the signed-in wallet (embedded or external) and returns the signed bytes.
// `address` is the wallet the caller built the transaction for; signing fails if that is no longer the session's wallet.
export async function signTransaction(bytes, address) {
  if (!state.authenticated || !state.wallet || (address && state.wallet.address !== address)) throw new Error('You signed out or switched wallets. Sign in with the same wallet to continue this draw.')
  if (injected) {
    if (!direct) throw new Error('Connect the wallet first.')
    const [out] = await direct.wallet.features['solana:signTransaction'].signTransaction({ account: direct.account, chain: CHAIN, transaction: bytes })
    return out.signedTransaction
  }
  if (!actions || !state.wallet) throw new Error('Sign in first.')
  const wallet = actions.wallets.find(w => w.address === state.wallet.address)
  if (!wallet) throw new Error('The signed-in wallet is no longer available. Sign in again.')
  const { signedTransaction } = await actions.signTransaction({ wallet, transaction: bytes, chain: CHAIN })
  return signedTransaction
}

function walletLabel(wallet, user) {
  const embedded = wallet.standardWallet?.name === 'Privy' || user?.linkedAccounts?.some(a => a.type === 'wallet' && a.walletClientType === 'privy' && a.address === wallet.address)
  return embedded ? 'Privy embedded wallet' : wallet.standardWallet?.name ?? 'External wallet'
}

function Bridge() {
  const { ready, authenticated, user, logout } = usePrivy()
  // Privy reports a cancelled or failed sign-in here (for example an origin not allowed for this app ID).
  const { login } = useLogin({ onComplete: () => publish({ error: null }), onError: error => publish({ error: error === 'exited_auth_flow' ? null : String(error) }) })
  const { wallets, ready: walletsReady } = useWallets()
  const { signTransaction: sign } = useSignTransaction()
  useEffect(() => {
    actions = { login, logout, wallets, signTransaction: sign }
    const list = authenticated ? wallets.map(w => ({ address: w.address, label: walletLabel(w, user) })) : []
    // Prefer the embedded wallet: it exists for every signed-in user and always supports Devnet.
    const wallet = list.find(w => w.label === 'Privy embedded wallet') ?? list[0] ?? null
    publish({
      ready: ready && (!authenticated || walletsReady), authenticated, wallets: list, wallet,
      user: user ? { id: user.id, email: user.email?.address ?? user.google?.email ?? null, method: user.linkedAccounts?.[0]?.type ?? null } : null,
    })
  }, [ready, authenticated, user, wallets, walletsReady, login, logout, sign])
  return null
}

let direct = null
async function connectInjected() {
  const { getWallets } = await import('@wallet-standard/app')
  const wallet = getWallets().get().find(w => w.chains.includes(CHAIN) && w.features['solana:signTransaction'] && w.features['standard:connect'])
  if (!wallet) throw new Error('No Solana wallet found in this browser.')
  const { accounts } = await wallet.features['standard:connect'].connect()
  const account = accounts.find(a => a.chains.includes(CHAIN))
  direct = { wallet, account }
  const w = { address: account.address, label: wallet.name + ' (direct, not Privy)' }
  publish({ ready: true, authenticated: true, wallet: w, wallets: [w], user: { id: null, email: null, method: 'injected' } })
}

let mounted = false
export function mountPrivy(rpcUrl = 'https://api.devnet.solana.com') {
  if (mounted) return
  mounted = true
  if (injected) return publish({ ready: true })
  const host = document.createElement('div')
  host.id = 'privy-root'
  document.body.append(host)
  const wss = rpcUrl.replace(/^http/, 'ws')
  try {
    createRoot(host).render(e(PrivyProvider, {
      appId: PRIVY_APP_ID,
      config: {
        // Only what the Privy app enables (email and Solana wallets). VITE_PRIVY_LOGIN_METHODS overrides it.
        loginMethods: (import.meta.env.VITE_PRIVY_LOGIN_METHODS || 'email,wallet').split(',').map(m => m.trim()).filter(Boolean),
        appearance: { walletChainType: 'solana-only', theme: 'light', accentColor: '#16140F', logo: 'https://luster.finance/brand/avatar-ink-400.png', landingHeader: 'Sign in to Luster', loginMessage: 'Devnet demo. Test tokens only.' },
        embeddedWallets: { solana: { createOnLogin: 'users-without-wallets' }, ethereum: { createOnLogin: 'off' } },
        externalWallets: { solana: { connectors: toSolanaWalletConnectors({ shouldAutoConnect: false }) } },
        solana: { rpcs: { [CHAIN]: { rpc: createSolanaRpc(rpcUrl), rpcSubscriptions: createSolanaRpcSubscriptions(wss) } } },
      },
    }, e(Bridge)))
  } catch (error) {
    publish({ error: error.message })
  }
}
