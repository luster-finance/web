import { afterAll, beforeEach, expect, spyOn, test } from "bun:test"

import * as notice from "../src/operation-notice"
import { connectedWallet } from "../src/wallet-access"
import { loadPrivyProvider } from "./load-privy-provider"

let retry: (() => void) | undefined
let logouts = 0
let failures = 0
let duringLogout: (() => void) | undefined
let open: { failure: string }[] = []
const priorLocation = Object.getOwnPropertyDescriptor(globalThis, "location")
Object.defineProperty(globalThis, "location", {
  configurable: true,
  value: new URL("http://localhost/"),
})
const { finishLogin, publishProviderSession, session, signOut } = await import("../src/privy")
const provider = await loadPrivyProvider()
const spies = [
  spyOn(notice, "showOperationFailure").mockImplementation((failure, run) => {
    retry = run
    const shown = { failure }
    open.push(shown)
    return () => {
      open = open.filter((other) => other !== shown)
    }
  }),
  spyOn(provider, "start").mockResolvedValue(undefined),
  spyOn(provider, "logout").mockImplementation(async () => {
    logouts++
    duringLogout?.()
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
  duringLogout = undefined
  open = []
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

test("Signing out from the menu closes the notice of the failed sign-out", async () => {
  await signOut()
  expect({ open, signedIn: session().authenticated }).toEqual({ open: [], signedIn: false })
})

test("A sign-out that fails again leaves one notice", async () => {
  failures = 1
  await signOut().catch(() => {})
  expect({ open, signedIn: session().authenticated }).toEqual({
    open: [{ failure: "logout" }],
    signedIn: true,
  })
})

test("Signing out leaves other notices open", async () => {
  notice.showOperationFailure("login")
  await signOut()
  expect(open).toEqual([{ failure: "login" }])
})

test("A sign-out that fails after the login ended shows no notice", async () => {
  failures = 1
  duringLogout = () =>
    publishProviderSession({ ready: true, authenticated: false, user: null, wallets: [] }, [])
  const failed = await signOut().then(
    () => false,
    () => true,
  )
  expect({ open, failed, signedIn: session().authenticated }).toEqual({
    open: [],
    failed: true,
    signedIn: false,
  })
})
