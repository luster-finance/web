import { afterAll, beforeEach, expect, mock, test } from "bun:test"

import { connectedWallet } from "../src/wallet-access"

let retry: (() => void) | undefined
let logouts = 0
let failures = 0
void mock.module("../src/operation-notice", () => ({
  showOperationFailure: (_: string, run: () => void) => {
    retry = run
  },
}))
void mock.module("../src/privy-provider", () => ({
  start: async () => {},
  logout: async () => {
    logouts++
    if (failures-- > 0) throw new Error("offline")
  },
}))

const priorLocation = Object.getOwnPropertyDescriptor(globalThis, "location")
Object.defineProperty(globalThis, "location", {
  configurable: true,
  value: new URL("http://localhost/"),
})
const { publishProviderSession, session, signOut } = await import("../src/privy")
if (priorLocation) Object.defineProperty(globalThis, "location", priorLocation)
else Reflect.deleteProperty(globalThis, "location")

let visitor = 0
const signedInWith = (address: string) =>
  publishProviderSession(
    {
      ready: true,
      authenticated: true,
      user: { id: `visitor-${visitor}`, email: null, method: "wallet" },
      wallets: [connectedWallet(address, "Synthetic")],
    },
    [{ address, label: "Synthetic", client: "phantom", verifiedAt: undefined }],
  )
const nextTask = () => new Promise((resolve) => setTimeout(resolve))

beforeEach(async () => {
  visitor++
  logouts = 0
  failures = 1
  signedInWith("first")
  await signOut().catch(() => {})
  await nextTask()
})

// Test files share one session module.
afterAll(() =>
  publishProviderSession({ ready: true, authenticated: false, user: null, wallets: [] }, []),
)

test("Retry after a failed sign-out signs the visitor out", async () => {
  retry?.()
  await nextTask()
  expect({ logouts, signedIn: session().authenticated }).toEqual({ logouts: 2, signedIn: false })
})

// Known gap: the notice closes, but no second sign-out is sent. Drop `failing` with the fix.
test.failing("Retry signs the visitor out after their wallet changed", async () => {
  signedInWith("second")
  retry?.()
  await nextTask()
  expect({ logouts, signedIn: session().authenticated }).toEqual({ logouts: 2, signedIn: false })
})
