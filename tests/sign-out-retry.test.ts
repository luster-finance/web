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
const { finishLogin, publishProviderSession, session, signOut } = await import("../src/privy")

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
afterAll(() => {
  publishProviderSession({ ready: true, authenticated: false, user: null, wallets: [] }, [])
  if (priorLocation) Object.defineProperty(globalThis, "location", priorLocation)
  else Reflect.deleteProperty(globalThis, "location")
})

test("Retry after a failed sign-out signs the visitor out", async () => {
  retry?.()
  await nextTask()
  expect({ logouts, signedIn: session().authenticated }).toEqual({ logouts: 2, signedIn: false })
})

test("Retry signs the visitor out after their wallet changed", async () => {
  signedInWith("second")
  retry?.()
  await nextTask()
  expect({ logouts, signedIn: session().authenticated }).toEqual({ logouts: 2, signedIn: false })
})

for (const [who, samePerson] of [
  ["the same person", true],
  ["another person", false],
] as const)
  test(`An old Retry leaves ${who} signed in after a new sign-in`, async () => {
    await signOut()
    if (!samePerson) visitor++
    finishLogin("success", `visitor-${visitor}`)
    signedInWith("first")
    retry?.()
    await nextTask()
    expect({ logouts, signedIn: session().authenticated }).toEqual({ logouts: 2, signedIn: true })
  })
