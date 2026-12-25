import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"

import { connectedWallet, emailSignIn } from "../src/wallet-access"
import { memoryStorage } from "./purchase-fixture"

type Account = { type: string; address: string; walletClientType?: string }
type Privy = typeof import("../src/privy")

const email: Account = { type: "email", address: "buyer@example.test" }
const embedded: Account = { type: "wallet", address: "embedded", walletClientType: "privy" }
const phantom: Account = { type: "wallet", address: "phantom", walletClientType: "phantom" }
const google: Account = { type: "google_oauth", address: "buyer@example.test" }
const emailOnly = [email, embedded]
const both = [email, embedded, phantom]

const bytes = Uint8Array.of(1)
const hide = { showWalletUIs: false } as const
const key = "luster-email-login"

let storage: ReturnType<typeof memoryStorage>
let visits = 0
let restore: (() => void)[] = []
let provider: typeof import("../src/privy-provider")

function define(name: "location" | "localStorage", value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, value })
  restore.push(() => {
    if (previous) Object.defineProperty(globalThis, name, previous)
    else Reflect.deleteProperty(globalThis, name)
  })
}

beforeEach(async () => {
  storage = memoryStorage()
  define("location", new URL("http://localhost/"))
  define("localStorage", storage)
  provider = await import("../src/privy-provider")
  const spies = [
    spyOn(provider, "start").mockResolvedValue(undefined),
    spyOn(provider, "sign").mockResolvedValue(Uint8Array.of(9)),
    spyOn(provider, "login").mockImplementation(() => undefined),
    spyOn(provider, "logout").mockImplementation(async () => {}),
  ]
  restore.push(() => {
    for (const spy of spies) spy.mockRestore()
  })
})
afterEach(() => {
  for (const undo of restore.reverse()) undo()
  restore = []
})

/** A new document: nothing in memory, the same storage. A reload and a later visit are both this. */
const visit = () => import(`../src/privy?confirmation=${++visits}`) as Promise<Privy>

/** What the bridge publishes for a buyer with these linked accounts. */
function signedIn(privy: Privy, id: string, accounts: Account[], signers = accounts) {
  const wallets = signers.filter((account) => account.type === "wallet")
  privy.publishProviderSession(
    {
      ready: true,
      authenticated: true,
      user: { id, email: email.address, method: accounts[0].type },
      emailSignIn: emailSignIn(accounts),
      wallets: wallets.map((wallet) => connectedWallet(wallet.address, wallet.address)),
    },
    accounts
      .filter((account) => account.type === "wallet")
      .map((wallet) => ({
        address: wallet.address,
        label: wallet.address,
        client: wallet.walletClientType,
        verifiedAt: undefined,
      })),
  )
}
const signedOut = (privy: Privy) =>
  privy.publishProviderSession({ ready: true, authenticated: false, user: null, wallets: [] }, [])

/** The buyer signs in through the modal, by the method Privy reports. */
async function signIn(privy: Privy, id: string, accounts: Account[], method: string) {
  spyOn(provider, "login").mockImplementation(() => {
    signedIn(privy, id, accounts)
    if (method === "siws") privy.finishLogin("success", id, null, phantom.address, method)
    else privy.finishLogin("success", id, undefined, undefined, method)
  })
  expect(await privy.signIn()).toBe(true)
}

async function confirmation(privy: Privy, address = embedded.address) {
  const sign = spyOn(provider, "sign")
  sign.mockClear()
  await privy.signTransaction(bytes, address, hide)
  expect(sign).toHaveBeenCalledTimes(1)
  return sign.mock.calls[0][2] ? "skipped" : "shown"
}

test("an email buyer who signed in with a wallet confirms after a reload", async () => {
  await signIn(await visit(), "buyer", both, "siws")
  const reloaded = await visit()
  signedIn(reloaded, "buyer", both)
  expect(await confirmation(reloaded)).toBe("shown")
})

test("a buyer who signed in by email skips the confirmation, and still does after a reload", async () => {
  for (const accounts of [both, [phantom, email, embedded]]) {
    const first = await visit()
    await signIn(first, "buyer", accounts, "email")
    expect(await confirmation(first)).toBe("skipped")
    const reloaded = await visit()
    signedIn(reloaded, "buyer", accounts)
    expect(await confirmation(reloaded)).toBe("skipped")
  }
})

test("a buyer whose only way in is email skips the confirmation with nothing saved", async () => {
  for (const accounts of [emailOnly, [embedded, email]]) {
    const returning = await visit()
    signedIn(returning, "buyer", accounts)
    expect(storage.values.size).toBe(0)
    expect(await confirmation(returning)).toBe("skipped")
  }
})

test("only a call that asks for it skips the confirmation", async () => {
  const privy = await visit()
  signedIn(privy, "buyer", emailOnly)
  await privy.signTransaction(bytes, embedded.address)
  expect(provider.sign).toHaveBeenLastCalledWith(bytes, embedded.address)
})

test("signing out, another buyer and another method each end what an email sign-in allowed", async () => {
  const left = await visit()
  await signIn(left, "buyer", both, "email")
  await left.signOut()
  expect(storage.values.has(key)).toBe(false)
  signedIn(left, "other", both)
  expect(await confirmation(left)).toBe("shown")

  const changed = await visit()
  await signIn(changed, "buyer", both, "email")
  signedIn(changed, "other", both)
  expect(await confirmation(changed)).toBe("shown")
  signedIn(changed, "buyer", both)
  expect(await confirmation(changed)).toBe("shown")

  for (const method of ["siws", "google_oauth"]) {
    const ended = await visit()
    await signIn(ended, "buyer", both, "email")
    signedOut(ended)
    await signIn(ended, "buyer", both, method)
    const reloaded = await visit()
    signedIn(reloaded, "buyer", both)
    expect(await confirmation(reloaded)).toBe("shown")
  }
})

test("a sign-in that is cut off before Privy names its method leaves nothing saved", async () => {
  storage.values.set(key, "buyer")
  const cut = await visit()
  spyOn(provider, "login").mockImplementation(() => cut.finishLogin("cancelled"))
  expect(await cut.signIn()).toBe(false)
  const reloaded = await visit()
  signedIn(reloaded, "buyer", both)
  expect(await confirmation(reloaded)).toBe("shown")
})

test("a session Privy restores is not taken for an email sign-in", async () => {
  const privy = await visit()
  signedIn(privy, "buyer", both)
  privy.finishLogin("existing", "buyer", undefined, undefined, "email")
  expect(await confirmation(privy)).toBe("shown")
})

test("a buyer with other ways in confirms unless this buyer's email sign-in is saved", async () => {
  for (const accounts of [both, [email, embedded, google]]) {
    for (const saved of [null, "", "other", "{", "true", "buyer "]) {
      storage.values.clear()
      if (saved !== null) storage.values.set(key, saved)
      const privy = await visit()
      signedIn(privy, "buyer", accounts)
      expect(await confirmation(privy)).toBe("shown")
    }
    storage.values.set(key, "buyer")
    const privy = await visit()
    signedIn(privy, "buyer", accounts)
    expect(await confirmation(privy)).toBe("skipped")
  }
})

test("storage that cannot be used shows the confirmation", async () => {
  const refuse = () => {
    throw new DOMException("Denied", "SecurityError")
  }
  for (const broken of [
    memoryStorage(true),
    { getItem: refuse, setItem: refuse, removeItem: refuse },
  ]) {
    define("localStorage", broken)
    const privy = await visit()
    await signIn(privy, "buyer", both, "email")
    expect(await confirmation(privy)).toBe("shown")
  }
})

test("an embedded wallet that is not the buyer's own never signs without a confirmation", async () => {
  const privy = await visit()
  const stranger = { ...embedded, address: "stranger" }
  signedIn(privy, "buyer", emailOnly, [stranger])
  for (const address of [stranger.address, embedded.address])
    expect(
      await privy.signTransaction(bytes, address, hide).catch((error) => error),
    ).toBeInstanceOf(Error)
  expect(provider.sign).not.toHaveBeenCalled()

  // The address is the buyer's, but it is not linked as an embedded wallet.
  signedIn(privy, "buyer", [email, { ...embedded, walletClientType: undefined }])
  expect(await confirmation(privy)).toBe("shown")
})

test("an external wallet always shows its own confirmation", async () => {
  const wallet = await visit()
  await signIn(wallet, "buyer", both, "siws")
  expect(await confirmation(wallet, phantom.address)).toBe("shown")

  storage.values.set(key, "buyer")
  const linked = await visit()
  signedIn(linked, "buyer", [email, phantom])
  expect(await confirmation(linked, phantom.address)).toBe("shown")
})

test("only the embedded wallet takes the option that hides Privy's confirmation", () => {
  const { signingOptions } = provider
  const hidden = { showWalletUIs: false } as const
  expect(signingOptions({ isPrivyWallet: true }, hidden)).toEqual({
    options: { uiOptions: hidden },
  })
  expect(signingOptions({ isPrivyWallet: true })).toBeUndefined()
  for (const external of [{}, { isPrivyWallet: false }, { name: "Phantom" }])
    expect(signingOptions(external, hidden)).toBeUndefined()
})

test("email is the only way in when nothing but Privy's own wallets is linked beside it", () => {
  const ethereum = { type: "wallet", walletClientType: "privy" }
  for (const accounts of [[email], emailOnly, [embedded, ethereum, email]])
    expect(emailSignIn(accounts)).toBe("only")
  for (const other of [
    phantom,
    google,
    { type: "wallet" },
    { type: "passkey" },
    { type: "smart_wallet" },
    { type: "custom_auth" },
  ])
    expect(emailSignIn([...emailOnly, other])).toBe("one of several")
  for (const accounts of [[], [embedded], [phantom], [google, embedded]])
    expect(emailSignIn(accounts)).toBe("none")
})
