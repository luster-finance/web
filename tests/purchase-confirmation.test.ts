import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"

import { connectedWallet, onlyEmbeddedWallets } from "../src/wallet-access"
import { loadPrivyProvider } from "./load-privy-provider"
import { memoryStorage } from "./purchase-fixture"

type Account = { type: string; address: string; walletClientType?: string }
type Privy = typeof import("../src/privy")

const email: Account = { type: "email", address: "buyer@example.test" }
const embedded: Account = { type: "wallet", address: "embedded", walletClientType: "privy" }
const newerEmbedded: Account = { ...embedded, walletClientType: "privy-v2" }
const phantom: Account = { type: "wallet", address: "phantom", walletClientType: "phantom" }
const google: Account = { type: "google_oauth", address: "buyer@example.test" }
const emailOnly = [email, embedded]
const both = [email, embedded, phantom]
const googleAndWallet = [google, embedded, phantom]

const bytes = Uint8Array.of(1)
const hide = { showWalletUIs: false } as const
const key = "luster-walletless-login"
const walletKey = "luster-login-wallet"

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
  provider = await loadPrivyProvider()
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
      user: { id, email: email.address },
      onlyEmbeddedWallets: onlyEmbeddedWallets(accounts),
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
    // An address comes with every method, but only a wallet sign-in proves that the wallet was used.
    privy.finishLogin("success", id, method === "siws" ? null : undefined, phantom.address, method)
  })
  expect(await privy.signIn()).toBe(true)
}

async function confirmation(privy: Privy, address = embedded.address) {
  const sign = spyOn(provider, "sign")
  sign.mockClear()
  await privy.signTransaction(bytes, address, hide)
  expect(sign).toHaveBeenCalledTimes(1)
  const skipped = !!sign.mock.calls[0][3]
  // What the page tells this buyer about a purchase goes by the same answer.
  expect(privy.embeddedWalletSession(address)).toBe(skipped)
  return skipped ? "skipped" : "shown"
}

test("an email buyer who signed in with a wallet confirms after a reload", async () => {
  await signIn(await visit(), "buyer", both, "siws")
  const reloaded = await visit()
  signedIn(reloaded, "buyer", both)
  expect(await confirmation(reloaded, phantom.address)).toBe("shown")
  // Without the saved wallet the page falls back to the embedded one, which still asks.
  storage.values.delete(walletKey)
  const returning = await visit()
  signedIn(returning, "buyer", both)
  expect(await confirmation(returning)).toBe("shown")
  // That confirmation can offer Retry, so the page still has to know whose wallet it is.
  expect(returning.isEmbeddedWallet(embedded.address)).toBe(true)
  expect(returning.isEmbeddedWallet(phantom.address)).toBe(false)
})

test("a buyer with a wallet who signed in by email or Google skips the confirmation, and still does after a reload", async () => {
  for (const [accounts, method] of [
    [both, "email"],
    [[phantom, email, embedded], "email"],
    [googleAndWallet, "google"],
    [[email, newerEmbedded, phantom], "email"],
  ] as const) {
    const first = await visit()
    await signIn(first, "buyer", [...accounts], method)
    expect(await confirmation(first)).toBe("skipped")
    const reloaded = await visit()
    signedIn(reloaded, "buyer", [...accounts])
    expect(await confirmation(reloaded)).toBe("skipped")
  }
})

test("a buyer whose only way in is email skips the confirmation with nothing saved", async () => {
  for (const accounts of [emailOnly, [embedded, email], [email, newerEmbedded]]) {
    const returning = await visit()
    signedIn(returning, "buyer", accounts)
    expect(storage.values.size).toBe(0)
    expect(await confirmation(returning)).toBe("skipped")
  }
})

test("a buyer who has only Google skips the confirmation at once, and on a later visit with nothing saved", async () => {
  const googleOnly = [google, embedded]
  const first = await visit()
  await signIn(first, "buyer", googleOnly, "google")
  expect(await confirmation(first)).toBe("skipped")
  storage.values.clear()
  const returning = await visit()
  signedIn(returning, "buyer", googleOnly)
  expect(await confirmation(returning)).toBe("skipped")
})

test("only a call that asks for it skips the confirmation", async () => {
  const privy = await visit()
  signedIn(privy, "buyer", emailOnly)
  await privy.signTransaction(bytes, embedded.address)
  expect(provider.sign).toHaveBeenLastCalledWith(bytes, embedded.address, false)
})

test("signing out, another buyer and a sign-in by any other method each end what an email sign-in allowed", async () => {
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

  for (const method of ["siws", "passkey", "sms", "twitter"]) {
    const ended = await visit()
    await signIn(ended, "buyer", both, "email")
    signedOut(ended)
    await signIn(ended, "buyer", both, method)
    expect(storage.values.has(key), method).toBe(false)
    storage.values.delete(walletKey)
    const reloaded = await visit()
    signedIn(reloaded, "buyer", both)
    expect(await confirmation(reloaded), method).toBe("shown")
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

test("a buyer with an external wallet or an unknown account confirms unless this buyer's own sign-in without a wallet is saved", async () => {
  const unknown: Account = { type: "added_later", address: "unknown" }
  for (const accounts of [both, googleAndWallet, [...emailOnly, unknown]]) {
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

test("a buyer has only this site's wallets until another wallet or an unknown account is linked", () => {
  for (const type of ["email", "google_oauth", "passkey", "custom_auth", "wallet"])
    expect(onlyEmbeddedWallets([embedded, { type, walletClientType: "privy" }]), type).toBe(true)
  expect(onlyEmbeddedWallets([email, newerEmbedded])).toBe(true)
  for (const other of [
    phantom,
    { type: "wallet" },
    { type: "smart_wallet" },
    { type: "cross_app" },
    { type: "farcaster" },
    { type: "authorization_key" },
    { type: "added_later" },
  ])
    expect(onlyEmbeddedWallets([...emailOnly, google, other]), other.type).toBe(false)
})

describe("the wallet a buyer signed in with", () => {
  const solflare: Account = { type: "wallet", address: "solflare", walletClientType: "solflare" }
  const account = (privy: Privy) => privy.session().wallet.account?.address
  /** A later document of the same buyer. */
  async function reload(accounts = both, id = "buyer", signers = accounts) {
    const privy = await visit()
    signedIn(privy, id, accounts, signers)
    return privy
  }

  test("is still the page's wallet after a reload and a later visit", async () => {
    for (const accounts of [both, [embedded, solflare, phantom], [newerEmbedded, phantom]]) {
      const first = await visit()
      await signIn(first, "buyer", accounts, "siws")
      expect(account(first)).toBe(phantom.address)
      for (let visits = 0; visits < 2; visits++) {
        const { wallet } = (await reload(accounts)).session()
        expect(wallet).toMatchObject({ kind: "connected", signer: { address: phantom.address } })
      }
    }
  })

  test("is the page's wallet after a sign-in that reloads the page itself", async () => {
    const first = await visit()
    spyOn(provider, "login").mockImplementation(() =>
      first.finishLogin("handled", "buyer", phantom.address, phantom.address, "siws"),
    )
    expect(await first.signIn()).toBe(false)
    expect(account(await reload())).toBe(phantom.address)
  })

  test("waits for its connection instead of giving way to the embedded wallet", async () => {
    await signIn(await visit(), "buyer", both, "siws")
    const reloaded = await reload(both, "buyer", [embedded])
    expect(reloaded.session().wallet).toMatchObject({
      kind: "disconnected",
      account: { address: phantom.address },
      signer: null,
    })
    signedIn(reloaded, "buyer", both)
    expect(reloaded.session().wallet.signer?.address).toBe(phantom.address)
  })

  test("gives way to the embedded wallet after a sign-in by another method", async () => {
    for (const method of ["email", "google"]) {
      const privy = await visit()
      await signIn(privy, "buyer", both, "siws")
      await privy.signOut()
      await signIn(privy, "buyer", both, method)
      expect(account(privy)).toBe(embedded.address)
      expect(account(await reload())).toBe(embedded.address)
    }
  })

  test("is forgotten on signing out, for another buyer and once a new sign-in starts", async () => {
    const left = await visit()
    await signIn(left, "buyer", both, "siws")
    expect(storage.values.has(walletKey)).toBe(true)
    await left.signOut()
    expect(storage.values.has(walletKey)).toBe(false)
    expect(account(await reload())).toBe(embedded.address)

    const changed = await visit()
    await signIn(changed, "buyer", both, "siws")
    signedIn(changed, "other", both)
    expect(account(changed)).toBe(embedded.address)
    signedIn(changed, "buyer", both)
    expect(account(changed)).toBe(embedded.address)

    await signIn(await visit(), "buyer", both, "siws")
    expect(account(await reload(both, "other"))).toBe(embedded.address)

    const cut = await visit()
    spyOn(provider, "login").mockImplementation(() => cut.finishLogin("cancelled"))
    expect(await cut.signIn()).toBe(false)
    expect(account(await reload())).toBe(embedded.address)
  })

  test("counts only while it is this buyer's linked external wallet", async () => {
    await signIn(await visit(), "buyer", both, "siws")
    const saved = storage.values.get(walletKey)!
    expect(account(await reload([email, embedded, solflare]))).toBe(embedded.address)
    for (const value of [
      "",
      "{",
      phantom.address,
      saved + " ",
      saved.replace("buyer", "other"),
      saved.replace(phantom.address, embedded.address),
    ]) {
      storage.values.set(walletKey, value)
      expect(account(await reload()), value).toBe(embedded.address)
    }
  })

  test("falls back to the embedded wallet on a reload when nothing can be saved", async () => {
    define("localStorage", memoryStorage(true))
    const first = await visit()
    await signIn(first, "buyer", both, "siws")
    expect(account(first)).toBe(phantom.address)
    expect(account(await reload())).toBe(embedded.address)
  })
})
