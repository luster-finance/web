import { describe, expect, test } from "bun:test"

import {
  confirmedLoginWallet,
  connectedWallet,
  isEmbeddedClient,
  walletAccess,
  type LinkedWallet,
} from "../src/wallet-access"

const guest = { ready: true, authenticated: false, user: null, wallets: [] }
const linkedWallet = (address: string, verifiedAt?: number, client = "phantom"): LinkedWallet => ({
  address,
  label: "Synthetic",
  client,
  verifiedAt,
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
    const user = { id, email: null, method: "wallet" }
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
        user: { id: "external-user", email: null, method: "wallet" },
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
  const user = { id: "email-user", email: "example@example.test", method: "email" }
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
  const user = { id: "several", email: null, method: "wallet" }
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
