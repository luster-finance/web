import type { Session } from "../../src/privy"

const anonymous: Session = {
  ready: true,
  authenticated: false,
  user: null,
  wallet: null,
  wallets: [],
  error: null,
}

export const session = () => anonymous
export function onSession(listener: (value: Session) => void) {
  listener(anonymous)
  return () => {}
}
export function mountPrivy() {}
export async function signIn() {
  throw new Error("Sign-in is disabled in PR previews.")
}
export async function signOut() {}
export async function signTransaction() {
  throw new Error("Signing is disabled in PR previews.")
}
