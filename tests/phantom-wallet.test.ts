import { describe, expect, test } from "bun:test"

import type { Wallet, WalletAccount } from "@wallet-standard/base"

import { reconnectingWallet } from "../src/phantom-wallet"

const refusal = (code: number) => Object.assign(new Error("Refused"), { code })
const failure = (request: Promise<unknown>) =>
  request.then(
    () => undefined,
    (error: unknown) => error,
  )
const account = (address: string): WalletAccount => ({
  address,
  publicKey: new Uint8Array(32),
  chains: ["solana:devnet"],
  features: ["solana:signMessage", "solana:signTransaction"],
})

/** A wallet that answers `standard:connect` with the account it holds, and asks the app only without one. */
function phantom(answers: { connect?: (string | Error)[]; sign: (Error | "signed")[] }) {
  const asked: string[] = []
  let held: WalletAccount[] = [account("buyer")]
  const sign = (what: string) => async (input: { account: WalletAccount }) => {
    asked.push(what)
    if (input.account !== held[0]) throw new Error("invalid account")
    const answer = answers.sign.shift()
    if (answer !== "signed") throw answer
    return ["signed"]
  }
  const wallet = reconnectingWallet({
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
          if (!held.length) {
            asked.push("connect")
            const answer = answers.connect?.shift()
            if (typeof answer !== "string") throw answer
            held = [account(answer)]
          }
          return { accounts: held }
        },
      },
      "standard:disconnect": {
        async disconnect() {
          asked.push("disconnect")
          held = []
        },
      },
      "solana:signMessage": { signMessage: sign("message") },
      "solana:signTransaction": { signTransaction: sign("transaction") },
    },
  } satisfies Wallet)
  const [signedIn] = wallet.accounts
  const ask = (feature: string, method: string) =>
    (
      wallet.features[feature as `${string}:${string}`] as Record<
        string,
        (input: object) => Promise<unknown>
      >
    )[method]!({ account: signedIn })
  return {
    asked,
    message: () => ask("solana:signMessage", "signMessage"),
    transaction: () => ask("solana:signTransaction", "signTransaction"),
  }
}

describe("a sign-in message", () => {
  test("refused as unauthorized connects once and asks again", async () => {
    const { asked, message } = phantom({ connect: ["buyer"], sign: [refusal(4100), "signed"] })
    expect(await message()).toEqual(["signed"])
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
    expect(await message()).toEqual(["signed"])
    expect(asked).toEqual(["message", "disconnect", "connect", "connect", "message"])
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
