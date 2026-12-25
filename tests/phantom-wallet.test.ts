import { afterAll, beforeAll, describe, expect, test } from "bun:test"

import { getWallets } from "@wallet-standard/app"
import type { Wallet, WalletAccount } from "@wallet-standard/base"

import { reconnectingWallet, registerReconnectingPhantom, type SignIn } from "../src/phantom-wallet"

const refusal = (code: number) => Object.assign(new Error("Refused"), { code })
const failure = (request: Promise<unknown>) =>
  request.then(
    () => undefined,
    (error: unknown) => error,
  )
const siws = (chain: string) => new TextEncoder().encode(`Version: 1\nChain ID: ${chain}\nNonce: a`)
const account = (address: string): WalletAccount => ({
  address,
  publicKey: new Uint8Array(32),
  chains: ["solana:devnet"],
  features: ["solana:signMessage", "solana:signTransaction"],
})

/** A wallet that answers `standard:connect` with the account it holds, and asks the app only without one. */
function phantom(
  answers: {
    connect?: (string | Error)[]
    disconnect?: "fails" | "hangs"
    /** The wallet has not heard of the new account when the app answers. */
    late?: boolean
    sign: (Error | "signed")[]
  },
  signIn: SignIn = { attempt: () => 0, onDevnet: () => Promise.reject(new Error("Not expected")) },
) {
  const asked: string[] = []
  let held: WalletAccount[] = [account("buyer")]
  const sign =
    (what: string) => async (input: { account: WalletAccount; message?: Uint8Array }) => {
      asked.push(
        new TextDecoder().decode(input.message).includes("Chain ID: devnet")
          ? `${what} devnet`
          : what,
      )
      if (input.account !== held[0]) throw new Error("invalid account")
      const answer = answers.sign.shift()
      if (answer !== "signed") throw answer
      return [{ signature: new Uint8Array(64) }]
    }
  // The app answers with an account. A wallet that holds the same one keeps it.
  const connectApp = async () => {
    asked.push("connect")
    const answer = answers.connect?.shift()
    if (typeof answer !== "string") throw answer
    if (held[0]?.address !== answer && !answers.late) held = [account(answer)]
    return { publicKey: answer }
  }
  const wallet = reconnectingWallet(
    {
      name: "Phantom",
      version: "1.0.0",
      icon: "data:image/svg+xml;base64,",
      chains: ["solana:devnet"],
      get accounts() {
        return held
      },
      features: {
        "standard:connect": {
          async connect() {
            if (!held.length) await connectApp()
            return { accounts: held }
          },
        },
        "standard:events": { on: () => () => {} },
        "standard:disconnect": {
          async disconnect() {
            asked.push("disconnect")
            if (answers.disconnect === "fails") throw refusal(4100)
            if (answers.disconnect === "hangs") await new Promise(() => {})
            held = []
          },
        },
        "solana:signMessage": { signMessage: sign("message") },
        "solana:signTransaction": { signTransaction: sign("transaction") },
      },
    } satisfies Wallet,
    signIn,
    connectApp,
  )
  const [signedIn] = wallet.accounts
  const ask = (feature: string, method: string) =>
    (
      wallet.features[feature as `${string}:${string}`] as Record<
        string,
        (input: object) => Promise<unknown>
      >
    )[method]!({ account: signedIn, message: siws("mainnet") })
  const changes: number[] = []
  const events = wallet.features["standard:events"] as {
    on(event: string, listener: (change: { accounts: unknown[] }) => void): void
  }
  events.on("change", ({ accounts }) => changes.push(accounts.length))
  const connect = () =>
    (wallet.features["standard:connect"] as { connect(): Promise<unknown> }).connect()
  return {
    asked,
    changes,
    connect,
    wallet,
    message: () => ask("solana:signMessage", "signMessage"),
    transaction: () => ask("solana:signTransaction", "signTransaction"),
  }
}

describe("a sign-in message", () => {
  test("refused as unauthorized connects once and asks again", async () => {
    const { asked, message } = phantom({ connect: ["buyer"], sign: [refusal(4100), "signed"] })
    expect(await message()).toHaveLength(1)
    expect(asked).toEqual(["message", "disconnect", "connect", "message"])
  })

  test("refused by the buyer is not sent again", async () => {
    const { asked, message } = phantom({ sign: [refusal(4001)] })
    expect(await failure(message())).toMatchObject({ code: 4001 })
    expect(asked).toEqual(["message"])
  })

  test("refused as unauthorized twice stops", async () => {
    const { asked, message } = phantom({ connect: ["buyer"], sign: [refusal(4100), refusal(4100)] })
    expect(await failure(message())).toMatchObject({ code: 4100 })
    expect(asked).toEqual(["message", "disconnect", "connect", "message"])
  })

  test("is not signed by another account, on the retry either", async () => {
    const { asked, message } = phantom({ connect: ["other", "other"], sign: [refusal(4100)] })
    expect(await failure(message())).toHaveProperty("message", "A different wallet is connected.")
    expect(await failure(message())).toHaveProperty("message", "A different wallet is connected.")
    expect(asked.filter((what) => what === "message")).toHaveLength(1)
  })

  test("connects again on the retry after a failed connection", async () => {
    const { asked, message } = phantom({
      connect: [refusal(-32603), "buyer"],
      sign: [refusal(4100), "signed"],
    })
    expect(await failure(message())).toMatchObject({ code: -32603 })
    expect(await message()).toHaveLength(1)
    expect(asked).toEqual(["message", "disconnect", "connect", "connect", "message"])
  })
})

describe.each(["fails", "hangs"] as const)("a wallet whose disconnect %s", (disconnect) => {
  test("signs in after the app itself connects", async () => {
    const { asked, message, wallet } = phantom({
      disconnect,
      connect: ["buyer"],
      sign: [refusal(4100), "signed"],
    })
    expect(await message()).toHaveLength(1)
    expect(asked).toEqual(["message", "disconnect", "connect", "message"])
    expect(wallet.accounts).toHaveLength(1)
  })

  test("shows no account until a connection succeeds", async () => {
    const { asked, changes, connect, transaction, wallet } = phantom({
      disconnect,
      connect: [refusal(-32603), "buyer"],
      sign: [refusal(4100), "signed"],
    })
    expect(await failure(transaction())).toMatchObject({ code: 4100 })
    expect(wallet.accounts).toEqual([])
    expect(await failure(connect())).toMatchObject({ code: -32603 })
    expect(wallet.accounts).toEqual([])
    await connect()
    expect(wallet.accounts).toHaveLength(1)
    expect(changes).toEqual([0, 1])
    await transaction()
    expect(asked).toEqual(["transaction", "disconnect", "connect", "connect", "transaction"])
  })

  test("shows no account when the app connects another one first", async () => {
    const { asked, message, wallet } = phantom({
      disconnect,
      late: true,
      connect: ["other"],
      sign: [refusal(4100)],
    })
    expect(await failure(message())).toHaveProperty("message", "A different wallet is connected.")
    expect(wallet.accounts).toEqual([])
    expect(asked).toEqual(["message", "disconnect", "connect"])
  })

  test("does not sign with another account", async () => {
    const { asked, message } = phantom({ disconnect, connect: ["other"], sign: [refusal(4100)] })
    expect(await failure(message())).toHaveProperty("message", "A different wallet is connected.")
    expect(asked).toEqual(["message", "disconnect", "connect"])
  })
})

test("no connection is asked for after the buyer closes the sign-in", async () => {
  let attempt = 0
  const { asked, message } = phantom(
    { connect: ["buyer"], sign: [refusal(4100)] },
    { attempt: () => attempt, onDevnet: () => Promise.reject(new Error("Not expected")) },
  )
  const answer = failure(message())
  attempt++
  expect(await answer).toHaveProperty("message", "User cancelled the sign-in.")
  expect(asked).toEqual(["message", "disconnect"])
})

describe("a mainnet sign-in message refused by a Phantom on Devnet", () => {
  const mismatch = new Error(
    "the app's signature request cannot be shown as the chain ID does not match the provided chain ID for verification",
  )
  const devnet = (attempt = () => 0) => {
    const signedIn: string[] = []
    const signIn: SignIn = {
      attempt,
      async onDevnet(address, sign) {
        await sign(siws("devnet"))
        signedIn.push(address)
      },
    }
    return { signedIn, signIn }
  }
  const settled = () => new Promise((resolve) => setTimeout(resolve))

  test.each([mismatch, refusal(-32000)])(
    "signs in once with a Devnet message: %p",
    async (error) => {
      const { signedIn, signIn } = devnet()
      const { asked, message } = phantom({ sign: [error, "signed"] }, signIn)
      void message()
      await settled()
      expect(asked).toEqual(["message", "message devnet"])
      expect(signedIn).toEqual(["buyer"])
    },
  )

  test("signs in after connecting again", async () => {
    const { signedIn, signIn } = devnet()
    const { asked, message } = phantom(
      { connect: ["buyer"], sign: [refusal(4100), mismatch, "signed"] },
      signIn,
    )
    void message()
    await settled()
    expect(asked).toEqual(["message", "disconnect", "connect", "message", "message devnet"])
    expect(signedIn).toEqual(["buyer"])
  })

  test.each([4001, -32603, -32002])("is not replaced after error %p", async (code) => {
    const { signedIn, signIn } = devnet()
    const { asked, message } = phantom({ sign: [refusal(code)] }, signIn)
    expect(await failure(message())).toMatchObject({ code })
    expect(asked).toEqual(["message"])
    expect(signedIn).toEqual([])
  })

  test("stops when the Devnet message is refused too", async () => {
    const { signedIn, signIn } = devnet()
    const { asked, message } = phantom({ sign: [mismatch, mismatch] }, signIn)
    expect(await failure(message())).toBe(mismatch)
    expect(asked).toEqual(["message", "message devnet"])
    expect(signedIn).toEqual([])
  })

  test("asks for nothing more after the buyer closes the sign-in", async () => {
    let attempt = 0
    const { signedIn, signIn } = devnet(() => attempt)
    const { asked, message } = phantom({ sign: [mismatch] }, signIn)
    const answer = failure(message())
    attempt++
    expect(await answer).toHaveProperty("message", "User cancelled the sign-in.")
    expect(asked).toEqual(["message"])
    expect(signedIn).toEqual([])
  })
})

describe("a transaction", () => {
  test("refused as unauthorized drops the account and is not sent again", async () => {
    const { asked, transaction } = phantom({ sign: [refusal(4100)] })
    expect(await failure(transaction())).toMatchObject({ code: 4100 })
    expect(asked).toEqual(["transaction", "disconnect"])
  })

  test("refused by the buyer keeps the account", async () => {
    const { asked, transaction } = phantom({ sign: [refusal(4001)] })
    expect(await failure(transaction())).toMatchObject({ code: 4001 })
    expect(asked).toEqual(["transaction"])
  })
})

describe("the wallet registry", () => {
  // Chromium calls the listeners of `window` in the order they were added, capturing or not. Bun does not.
  const listeners: [string, (event: Event) => void][] = []
  const page = {
    addEventListener: (type: string, listener: (event: Event) => void) =>
      void listeners.push([type, listener]),
    dispatchEvent: (event: Event) => {
      for (const [type, listener] of [...listeners]) if (type === event.type) listener(event)
      return true
    },
  }
  type Register = { register: (wallet: Wallet) => void }
  const injected = (name: string): Wallet => ({
    name,
    version: "1.0.0",
    icon: "data:image/svg+xml;base64,",
    chains: ["solana:devnet"],
    accounts: [],
    features: {},
  })
  const announce = (wallet: Wallet) => {
    const offer = ({ register }: Register) => register(wallet)
    page.addEventListener("wallet-standard:app-ready", (event) =>
      offer((event as CustomEvent<Register>).detail),
    )
    page.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: offer }))
  }
  const before = Object.getOwnPropertyDescriptor(globalThis, "window")
  beforeAll(() => {
    Object.defineProperty(globalThis, "window", { configurable: true, value: page })
  })
  afterAll(() => {
    if (before) Object.defineProperty(globalThis, "window", before)
    else Reflect.deleteProperty(globalThis, "window")
  })

  test("lists the reconnecting Phantom before the one the app injected", () => {
    const { dispatchEvent } = page
    const phantom = injected("Phantom")
    const solflare = injected("Solflare")
    announce(solflare)
    announce(phantom)
    registerReconnectingPhantom({ attempt: () => 0, onDevnet: () => Promise.resolve() })
    const registered = getWallets().get()
    expect(registered.map(({ name }) => name)).toEqual(["Phantom", "Solflare", "Phantom"])
    expect(registered.indexOf(phantom)).toBe(2)
    expect(registered[1]).toBe(solflare)
    expect(page.dispatchEvent).toBe(dispatchEvent)

    // A Phantom that the app injects after the page has started.
    const late = injected("Phantom")
    announce(late)
    const added = getWallets().get().slice(3)
    expect(added.map(({ name }) => name)).toEqual(["Phantom", "Phantom"])
    expect(added.indexOf(late)).toBe(1)
  })
})
