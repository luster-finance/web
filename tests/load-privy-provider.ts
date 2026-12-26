import { mock } from "bun:test"

/**
 * The provider registers Phantom as it loads, and the wallet registry keeps its first state for the whole run.
 * tests/phantom-wallet.test.ts needs that first state, so it is left alone here.
 */
export async function loadPrivyProvider() {
  const phantom = { ...(await import("../src/phantom-wallet")) }
  await mock.module("../src/phantom-wallet", () => ({
    ...phantom,
    registerReconnectingPhantom() {},
  }))
  // src/privy.ts reads the address as it loads.
  const location = Object.getOwnPropertyDescriptor(globalThis, "location")
  if (!location)
    Object.defineProperty(globalThis, "location", {
      configurable: true,
      value: new URL("http://localhost/"),
    })
  try {
    return await import("../src/privy-provider")
  } finally {
    if (!location) Reflect.deleteProperty(globalThis, "location")
    await mock.module("../src/phantom-wallet", () => phantom)
  }
}
