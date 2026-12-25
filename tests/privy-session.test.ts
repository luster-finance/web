import { describe, expect, spyOn, test } from "bun:test"

import {
  confirmedLoginWallet,
  connectedWallet,
  isEmbeddedClient,
  walletAccess,
  type LinkedWallet,
} from "../src/wallet-access"
import { loadPrivyProvider } from "./load-privy-provider"

const guest = { ready: true, authenticated: false, user: null, wallets: [] }
const linkedWallet = (address: string, verifiedAt?: number, client = "phantom"): LinkedWallet => ({
  address,
  label: "Synthetic",
  client,
  verifiedAt,
})

test("a login without a reported wallet is told apart from a buyer whose first wallet is being made", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "location")
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("http://localhost/"),
  })
  const { finishLogin, publishProviderSession, signIn } = await import("../src/privy")
  const provider = await loadPrivyProvider()
  const start = spyOn(provider, "start").mockResolvedValue(undefined)
  const login = spyOn(provider, "login")
  const reported = async (method: string, answer: () => void) => {
    login.mockImplementation(() => {
      const user = { id: method, email: null }
      publishProviderSession({ ...guest, authenticated: true, user }, [])
      answer()
    })
    const accounts: unknown[] = []
    await signIn((account) => accounts.push(account))
    publishProviderSession(guest, [])
    return accounts
  }
  try {
    // Solana sign-in, but Privy named no account: the draw does not go on by itself.
    expect(
      await reported("wallet", () => finishLogin("success", "wallet", null, null, "siws")),
    ).toEqual([{ user: "wallet", address: undefined }])
    expect(
      await reported("email", () => finishLogin("success", "email", undefined, undefined, "email")),
    ).toEqual([{ user: "email", address: null }])
  } finally {
    publishProviderSession(guest, [])
    login.mockRestore()
    start.mockRestore()
    if (previous) Object.defineProperty(globalThis, "location", previous)
    else Reflect.deleteProperty(globalThis, "location")
  }
})

test("Privy publishes a complete account and holds it through a readiness gap", async () => {
  const priorLocation = Object.getOwnPropertyDescriptor(globalThis, "location")
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("http://localhost/"),
  })
  const { onSession, publishProviderSession } = await import("../src/privy")
  if (priorLocation) Object.defineProperty(globalThis, "location", priorLocation)
  else Reflect.deleteProperty(globalThis, "location")

  const account = (id: string) => {
    const user = { id, email: null }
    return { ready: true, authenticated: true, user, wallets: [connectedWallet(id, "Synthetic")] }
  }
  const first = account("first")
  const second = account("second")
  const visible: string[] = []
  const stop = onSession((state) => {
    const value = state.authenticated
      ? (state.wallet.account?.address ?? "incomplete")
      : "anonymous"
    if (visible.at(-1) !== value) visible.push(value)
  })
  try {
    const resolving = { ready: false, wallets: [] }
    publishProviderSession({ ...first, ...resolving }, [])
    publishProviderSession(first, [linkedWallet("first")])
    publishProviderSession({ ...guest, ready: false }, [])
    publishProviderSession({ ...first, ...resolving }, [])
    publishProviderSession({ ...second, ...resolving }, [])
    publishProviderSession(second, [linkedWallet("second")])
    publishProviderSession(guest, [])
    expect(visible).toEqual(["anonymous", "first", "anonymous", "second", "anonymous"])
  } finally {
    stop()
  }
})

test("a restored external login exposes the same account without exposing a signer", async () => {
  const priorLocation = Object.getOwnPropertyDescriptor(globalThis, "location")
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("http://localhost/"),
  })
  const { publishProviderSession, session } = await import("../src/privy")
  const { walletScope } = await import("../src/wallet-scope")
  if (priorLocation) Object.defineProperty(globalThis, "location", priorLocation)
  else Reflect.deleteProperty(globalThis, "location")
  const account = linkedWallet("external-address")
  try {
    publishProviderSession(
      {
        ...guest,
        authenticated: true,
        user: { id: "external-user", email: null },
      },
      [account],
    )
    expect(session().wallet.signer).toBeNull()
    expect(walletScope()?.address).toBe(account.address)
  } finally {
    publishProviderSession(guest, [])
  }
})

test("embedded wallet creation and its signed-in reload use the existing wallet", async () => {
  const { publishProviderSession, session } = await import("../src/privy")
  const user = { id: "email-user", email: "example@example.test" }
  const embedded = linkedWallet("embedded", undefined, "privy")
  const external = linkedWallet("external")
  const signer = connectedWallet("embedded", "Privy")
  try {
    publishProviderSession({ ...guest, authenticated: true, user }, [])
    expect(session().wallet.kind).toBe("creating")
    publishProviderSession({ ...guest, authenticated: true, user, wallets: [signer] }, [embedded])
    expect(session().wallet.signer).toBe(signer)
    publishProviderSession(guest, [])
    publishProviderSession(
      {
        ...guest,
        authenticated: true,
        user,
        wallets: [connectedWallet("external", "Phantom"), signer],
      },
      [external, embedded],
    )
    expect(session().wallet.account?.address).toBe("embedded")
    expect(session().wallet.signer).toBe(signer)
  } finally {
    publishProviderSession(guest, [])
  }
})

test("the fresh login choice stays on the same linked address when the signer disappears", async () => {
  const { publishProviderSession, rememberWallet, session } = await import("../src/privy")
  const user = { id: "several", email: null }
  const identity = { ...guest, authenticated: true, user }
  const a = linkedWallet("a", 5)
  const b = linkedWallet("b", 10)
  const signer = connectedWallet("b", "Phantom")
  try {
    expect(confirmedLoginWallet([a, b], [signer], "b")).toBe("b")
    expect(confirmedLoginWallet([a, b], [signer], "a")).toBeNull()
    expect(confirmedLoginWallet([linkedWallet("a", 10), b], [signer], "b")).toBeNull()
    publishProviderSession({ ...identity, wallets: [signer] }, [linkedWallet("a", 10), b])
    expect(session().wallet.kind).toBe("unselected")
    rememberWallet(user.id, "b")
    publishProviderSession({ ...identity, wallets: [signer] }, [a, b])
    expect(session().wallet.signer).toBe(signer)
    publishProviderSession(identity, [linkedWallet("a", 15), b])
    expect(session().wallet.account?.address).toBe("b")
    expect(session().wallet.signer).toBeNull()
    publishProviderSession(identity, [a, linkedWallet("c")])
    expect(session().wallet.kind).toBe("unselected")
  } finally {
    publishProviderSession(guest, [])
  }
})

test("a wallet sign-in still asks for a choice between external accounts it cannot tell apart", async () => {
  const { finishLogin, publishProviderSession, session } = await import("../src/privy")
  const a = linkedWallet("a", 10)
  const b = linkedWallet("b", 10)
  const user = { id: "tied", email: null }
  const signer = connectedWallet(b.address, b.label)
  const login = confirmedLoginWallet([a, b], [signer], b.address)
  try {
    publishProviderSession({ ...guest, authenticated: true, user, wallets: [signer] }, [a, b])
    finishLogin("success", user.id, login, b.address, "siws")
    expect(session().wallet.kind).toBe("unselected")
  } finally {
    publishProviderSession(guest, [])
  }
})

test("a wallet sign-in uses the external account even when the buyer has an embedded wallet", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "location")
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("http://localhost/"),
  })
  const { finishLogin, publishProviderSession, session, signIn } = await import("../src/privy")
  const provider = await loadPrivyProvider()
  const start = spyOn(provider, "start").mockResolvedValue(undefined)
  const user = { id: "both-wallets", email: null }
  const embedded = linkedWallet("embedded", undefined, "privy")
  const external = linkedWallet("external")
  const embeddedSigner = connectedWallet(embedded.address, embedded.label)
  const externalSigner = connectedWallet(external.address, external.label)
  const identity = { ...guest, authenticated: true, user }
  const login = spyOn(provider, "login").mockImplementation(() => {
    publishProviderSession({ ...identity, wallets: [embeddedSigner] }, [embedded, external])
    finishLogin("success", user.id, null, external.address, "siws")
  })
  const buyer: Array<string | null | undefined> = []
  try {
    await signIn((account) => buyer.push(account?.address))
    expect(buyer).toEqual([external.address])
    expect(session().wallet.account?.address).toBe(external.address)
    expect(session().wallet.signer).toBeNull()

    publishProviderSession({ ...identity, wallets: [embeddedSigner, externalSigner] }, [
      embedded,
      external,
    ])
    expect(session().wallet.signer).toBe(externalSigner)

    // Signing out ends it. tests/purchase-confirmation.test.ts covers the same sign-in after a reload.
    publishProviderSession(guest, [])
    publishProviderSession({ ...identity, wallets: [embeddedSigner, externalSigner] }, [
      embedded,
      external,
    ])
    expect(session().wallet.signer).toBe(embeddedSigner)
  } finally {
    publishProviderSession(guest, [])
    login.mockRestore()
    start.mockRestore()
    if (previous) Object.defineProperty(globalThis, "location", previous)
    else Reflect.deleteProperty(globalThis, "location")
  }
})

describe("wallets Privy holds for the buyer", () => {
  const access = (linked: LinkedWallet[], preferred: string | null = null) =>
    walletAccess(linked, [], preferred, false).account?.address
  const indexed = (address: string, client: string, index?: number) => ({
    ...linkedWallet(address, undefined, client),
    index,
  })

  test("only privy and privy-v2 are embedded", () => {
    expect(["privy", "privy-v2"].map(isEmbeddedClient)).toEqual([true, true])
    expect(["phantom", "privy-v3", "", undefined].map(isEmbeddedClient)).toEqual([
      false,
      false,
      false,
      false,
    ])
  })

  for (const client of ["privy", "privy-v2"]) {
    test(`a ${client} wallet wins over a remembered external one`, () => {
      const embedded = indexed("embedded", client)
      expect(access([linkedWallet("external"), embedded], "external")).toBe("embedded")
      expect(access([indexed("second", client, 1), indexed("first", client, 0)])).toBe("first")
    })

    test(`a ${client} wallet is never the external wallet of a login`, () => {
      const embedded = linkedWallet("embedded", 10, client)
      const signers = [connectedWallet("embedded", "Privy"), connectedWallet("external", "Phantom")]
      expect(confirmedLoginWallet([embedded], signers, "embedded")).toBeNull()
      expect(
        confirmedLoginWallet([embedded, linkedWallet("external", 5)], signers, "external"),
      ).toBe("external")
    })

    test(`a ${client} wallet has no external connection to ask for`, async () => {
      const { publishProviderSession, reconnectWallet } = await import("../src/privy")
      const user = { id: "email-user", email: "example@example.test", method: "email" }
      try {
        publishProviderSession({ ...guest, authenticated: true, user }, [
          linkedWallet("embedded", undefined, client),
        ])
        expect(await reconnectWallet(new AbortController().signal)).toBe("unavailable")
      } finally {
        publishProviderSession(guest, [])
      }
    })
  }

  test("a buyer with a privy wallet keeps it when a privy-v2 wallet is linked too", () => {
    const newer = indexed("newer", "privy-v2", 0)
    expect(access([newer, indexed("second", "privy", 2), indexed("first", "privy", 1)])).toBe(
      "first",
    )
    expect(access([newer, indexed("unnumbered", "privy")])).toBe("unnumbered")
  })
})
