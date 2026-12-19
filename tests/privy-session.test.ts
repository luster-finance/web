import { expect, test } from "bun:test"

test("Privy publishes a complete account and holds it through a readiness gap", async () => {
  const priorLocation = Object.getOwnPropertyDescriptor(globalThis, "location")
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: new URL("http://localhost/"),
  })
  const { onSession, publishProviderSession } = await import("../src/privy")
  if (priorLocation) Object.defineProperty(globalThis, "location", priorLocation)
  else Reflect.deleteProperty(globalThis, "location")

  const guest = { ready: false, authenticated: false, user: null, wallet: null, wallets: [] }
  const account = (id: string) => {
    const user = { id, email: null, method: "wallet" }
    const wallet = { address: id, label: "Synthetic" }
    return { ready: true, authenticated: true, user, wallet, wallets: [wallet] }
  }
  const first = account("first")
  const second = account("second")
  const visible: string[] = []
  const stop = onSession((state) => {
    const value = state.authenticated ? (state.wallet?.address ?? "incomplete") : "anonymous"
    if (visible.at(-1) !== value) visible.push(value)
  })
  try {
    const resolving = { ready: false, wallet: null, wallets: [] }
    publishProviderSession({ ...first, ...resolving })
    publishProviderSession(first)
    publishProviderSession(guest)
    publishProviderSession({ ...first, ...resolving })
    publishProviderSession({ ...second, ...resolving })
    publishProviderSession(second)
    publishProviderSession({ ...guest, ready: true })
    expect(visible).toEqual(["anonymous", "first", "anonymous", "second", "anonymous"])
  } finally {
    stop()
  }
})
