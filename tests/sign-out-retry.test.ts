import { afterAll, beforeEach, expect, spyOn, test } from "bun:test"

import * as notice from "../src/operation-notice"
import { connectedWallet } from "../src/wallet-access"
import { loadPrivyProvider } from "./load-privy-provider"

let retry: (() => void) | undefined
let logouts = 0
let failures = 0
const priorLocation = Object.getOwnPropertyDescriptor(globalThis, "location")
Object.defineProperty(globalThis, "location", {
  configurable: true,
  value: new URL("http://localhost/"),
})
const { finishLogin, publishProviderSession, session, signOut } = await import("../src/privy")
const provider = await loadPrivyProvider()
const spies = [
  spyOn(notice, "showOperationFailure").mockImplementation((_, run) => {
    retry = run
  }),
  spyOn(provider, "start").mockResolvedValue(undefined),
  spyOn(provider, "logout").mockImplementation(async () => {
    logouts++
    if (failures-- > 0) throw new Error("offline")
  }),
]

let visitor = 0
const signedInWith = (address: string) =>
  publishProviderSession(
    {
      ready: true,
      authenticated: true,
      user: { id: `visitor-${visitor}`, email: null },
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
  for (const spy of spies) spy.mockRestore()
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
