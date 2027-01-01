import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from "bun:test"

import { Program } from "@anchor-lang/core"
import { ed25519 } from "@noble/curves/ed25519"
import {
  ComputeBudgetInstruction,
  ComputeBudgetProgram,
  Ed25519Program,
  Connection,
  Keypair,
  PACKET_DATA_SIZE,
  PublicKey,
  SendTransactionError,
  SolanaJSONRPCError,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
  type Message,
  SYSVAR_SLOT_HASHES_PUBKEY,
} from "@solana/web3.js"
import bs58 from "bs58"

import { clusters, MAX_TRANSACTION_VERSION } from "../src/clusters"
import {
  ecvrfConfigAddress,
  ecvrfRecordAddress,
  gachaProgram,
  machineTicket,
  maxTransactionVersion,
  poolAddress,
  readEcvrfProof,
  restoreEcvrfProof,
  type EcvrfProof,
  type EcvrfSlotHashCheck,
  type EcvrfSlotHashRead,
} from "../src/contracts/idl/sdk/gacha.mts"
import idl from "../src/contracts/idl/sdk/idl/gacha.json"
import { balanceForDraw } from "../src/edition/draw-balance"
import { BLOCK_READ_MS, checkBlockValue, checkSavedBlockValue } from "../src/gacha/block-value"
import { displayedSol } from "../src/gacha/draw-wallet-ui"
import { purchaseAccounts, readNetworkCost } from "../src/gacha/network-cost"
import {
  PREPARE_MS,
  PURCHASE_READ_MS,
  purchaseFlow,
  READ_MS,
  type PurchaseServices,
  type PurchaseSubmission,
} from "../src/gacha/purchase"
import {
  checkQuote,
  purchaseChain,
  SEND_MS,
  type PurchaseChainOptions,
} from "../src/gacha/purchase-chain"
import * as evidence from "../src/gacha/purchase-evidence"
import { purchaseRecord, type OpenPurchase, type SavedPurchase } from "../src/gacha/purchase-record"
import { RpcRateLimit } from "../src/gacha/purchase-rpc"
import { purchaseView, type PurchaseState } from "../src/gacha/purchase-view"
import type { WalletSignature } from "../src/wallet-access"
import { v3Config } from "../worker/v3/api"
import {
  assertWalletLamports,
  fixtureRpcError,
  GENESIS,
  holdLock,
  memoryStorage,
  testChain,
} from "./purchase-fixture"

const PRICE = 120_000
const COST = 3_000_000
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
}
const reported = spyOn(globalThis, "reportError").mockImplementation(() => {})
const mockProofFetch = (respond: (...args: Parameters<typeof fetch>) => Promise<Response>) =>
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(respond, { preconnect: fetch.preconnect }),
  )
const pages: AbortController[] = []
afterEach(() => {
  for (const page of pages.splice(0)) page.abort()
  reported.mockClear()
})

/** One tab of one buyer: the real flow, record and SDK over a chain in memory. */
async function visit(
  chain = testChain(),
  storage: ReturnType<typeof memoryStorage> = memoryStorage(),
  change: Partial<PurchaseChainOptions> = {},
  overrides: Partial<
    Pick<PurchaseServices<SavedPurchase>, "buy" | "canPay" | "connectWallet" | "readCost">
  > = {},
  autoShow = true,
) {
  await chain.ready()
  const page = new AbortController()
  pages.push(page)
  const buyer = chain.buyer.toBase58()
  const record = purchaseRecord(storage, { program: gachaProgram.toBase58(), buyer }, storage.alone)
  const wallet = {
    asked: 0,
    hidden: [] as boolean[],
    answer: chain.sign as (bytes: Uint8Array) => Promise<WalletSignature>,
  }
  let active = true
  const services = purchaseChain({
    connection: chain.connection,
    readConnection: ({ read }) =>
      Object.assign(Object.create(chain.connection) as Connection, {
        getGenesisHash: () => read(() => chain.rpc.getGenesisHash()),
        getLatestBlockhash: () => read(() => chain.rpc.getLatestBlockhash()),
        getAccountInfo: (key: Parameters<Connection["getAccountInfo"]>[0]) =>
          read(() => chain.rpc.getAccountInfo(key)),
        getMultipleAccountsInfoAndContext: (
          ...args: Parameters<Connection["getMultipleAccountsInfoAndContext"]>
        ) => read(() => chain.connection.getMultipleAccountsInfoAndContext(...args)),
      } satisfies Partial<typeof chain.rpc>),
    genesisHash: GENESIS,
    buyer,
    price: PRICE,
    record,
    active: () => active,
    signal: page.signal,
    canSign: async () => true,
    embeddedWallet: () => false,
    quote: (request) => chain.quote(request),
    signTransaction(bytes, _buyer, hideWalletUI) {
      wallet.asked++
      wallet.hidden.push(hideWalletUI)
      return wallet.answer(bytes)
    },
    isCancellation: (error) => error instanceof Error && error.message === "User rejected",
    lock: (key, run) =>
      storage.locks.request(key, { ifAvailable: true }, (held) => (held ? run() : null)),
    readPublished: async () => ({ kind: "missing" }),
    ...change,
  })
  const states: PurchaseState[] = []
  const delivered: SavedPurchase[] = []
  const submissions: { submission: PurchaseSubmission; saved: OpenPurchase | undefined }[] = []
  let showResult = (): void => {}
  const connectionFailures: string[] = []
  let wait = Promise.withResolvers<void>()
  const { open } = record.read()
  const flow = purchaseFlow({
    services: {
      ...services,
      readIntake: async () => "open",
      readCost: async () => COST,
      canPay: async () => true,
      embeddedSession: () => false,
      ...overrides,
    },
    price: PRICE,
    start: open && { own: { stage: "sent", paid: open.paid, signature: open.signature } },
    onChange: (state) => states.push(state),
    onDelivered(result, seen) {
      delivered.push(result)
      showResult = seen
      if (autoShow) showResult()
    },
    onSubmitted: (submission) => submissions.push({ submission, saved: record.read().open }),
    onShort: () => {},
    onConnectionFailure: (result) => connectionFailures.push(result),
    signal: page.signal,
    sleep: () => wait.promise,
  })
  await settle()
  return {
    chain,
    services,
    connectionFailures,
    storage,
    record,
    wallet,
    delivered,
    submissions,
    async showResult() {
      showResult()
      await settle()
    },
    view: () => purchaseView(states.at(-1)!),
    steps: () => [...new Set(states.map((state) => purchaseView(state).step))],
    leave() {
      active = false
      page.abort()
    },
    async press(...args: Parameters<typeof flow.draw>) {
      void flow.draw(...args)
      await settle()
    },
    async check() {
      void flow.check()
      await settle()
    },
    async tick() {
      const done = wait
      wait = Promise.withResolvers()
      done.resolve()
      await settle()
    },
  }
}

describe("one purchase", () => {
  for (const { label, shown, actual, hide } of [
    {
      label: "both amounts visible",
      shown: { price: PRICE, cost: COST },
      actual: COST,
      hide: true,
    },
    {
      label: "fee still loading",
      shown: { price: PRICE, cost: null },
      actual: COST,
      hide: false,
    },
    { label: "price unavailable", shown: { price: null, cost: COST }, actual: COST, hide: false },
    {
      label: "fee higher on screen",
      shown: { price: PRICE, cost: COST },
      actual: COST + 100_000,
      hide: false,
    },
    {
      label: "fee changed below display precision",
      shown: { price: PRICE, cost: COST },
      actual: COST + 1,
      hide: true,
    },
    {
      label: "fee decreased",
      shown: { price: PRICE, cost: COST },
      actual: COST - 100_000,
      hide: true,
    },
  ])
    test(`the signature sees the confirmation choice with ${label}`, async () => {
      let fee = COST
      const tab = await visit(
        testChain(),
        memoryStorage(),
        {},
        {
          readCost: async () => fee,
        },
      )
      fee = actual
      await tab.press(undefined, shown)
      expect(tab.wallet.hidden).toEqual([hide])
    })

  test("a fee shown as unavailable still asks for wallet confirmation after the press reads it", async () => {
    let unavailable = true
    const tab = await visit(
      testChain(),
      memoryStorage(),
      {},
      {
        async readCost() {
          if (unavailable) throw new Error("No fee answer")
          return COST
        },
      },
    )
    await tab.tick()
    expect(tab.view().step).toBe("unreadable")
    const shown = { price: displayedSol("0.00012 SOL"), cost: displayedSol("—") }
    unavailable = false
    await tab.press(undefined, shown)
    expect(tab.wallet.hidden).toEqual([false])
  })

  // With both amounts on screen, no wallet confirmation stands between the press and the signature.
  for (const [confirmation, amounts] of [
    ["with", undefined],
    ["without", { price: PRICE, cost: COST }],
  ] as const)
    for (const reason of ["expired", "differentAccount"] as const) {
      test(`a press ${confirmation} confirmation blocked by ${reason} before the quote leaves the next draw available`, async () => {
        const chain = testChain()
        const check = chain.rpc.getGenesisHash
        let valid = true
        let quotes = 0
        chain.rpc.getGenesisHash = async () => {
          valid = false
          return check()
        }
        const tab = await visit(chain, memoryStorage(), {
          quote: (request) => {
            quotes++
            return chain.quote(request)
          },
        })
        await tab.press(() => (valid ? null : reason), amounts)
        expect(quotes).toBe(0)
        expect(tab.wallet.asked).toBe(0)
        expect(tab.view().step).toBe("ready")
        if (reason === "expired")
          expect(tab.view().notice).toMatchObject({ about: "unreadable", title: "Can’t check now" })
        else expect(tab.view().notice).toBeNull()
        await tab.press(undefined, amounts)
        expect(quotes).toBe(1)
        expect(tab.wallet.hidden).toEqual([!!amounts])
        expect(tab.chain.calls.sent).toBe(1)
      })

      test(`a press ${confirmation} confirmation asks for no signature when ${reason} as its quote arrives`, async () => {
        const chain = testChain()
        let valid = true
        const tab = await visit(chain, memoryStorage(), {
          async quote(request) {
            const answer = await chain.quote(request)
            valid = false
            return answer
          },
        })
        await tab.press(() => (valid ? null : reason), amounts)
        expect(tab.wallet.asked).toBe(0)
        expect(tab.chain.calls.sent).toBe(0)
        expect(tab.record.read().open).toBeUndefined()
        await tab.press(undefined, amounts)
        expect(tab.wallet.asked).toBe(1)
      })
    }

  // Otherwise the wallet asks for a signature while the buyer's press on another page still loads.
  test.each([
    ["goes on", true, 1],
    ["ends", false, 0],
  ] as const)(
    "a quote that arrives while the buyer may leave waits, and the purchase %s once that is settled",
    async (_name, stays, asked) => {
      const settled = Promise.withResolvers<boolean>()
      let quoted = false
      const chain = testChain()
      const tab = await visit(chain, memoryStorage(), {
        async quote(request) {
          const answer = await chain.quote(request)
          quoted = true
          return answer
        },
      })
      const outcome = tab.services.buy({
        deadline: performance.now() + 60_000,
        walletOpens() {},
        signed() {},
        submitted() {},
        canStart: ({ when }) => (when === "beforeWallet" ? settled.promise : true),
        hideWalletUI: () => true,
      })
      await settle()
      expect(quoted).toBe(true)
      expect(tab.wallet.asked).toBe(0)
      settled.resolve(stays)
      expect(await outcome).toBe(stays ? "sent" : "abandoned")
      expect(tab.wallet.asked).toBe(asked)
      expect(chain.calls.sent).toBe(asked)
    },
  )

  test("a quote above the price on screen is never signed, with or without confirmation", async () => {
    for (const amounts of [undefined, { price: PRICE, cost: COST }]) {
      const chain = testChain()
      const tab = await visit(chain, memoryStorage(), {
        quote: (request) => chain.quote({ ...request, price: PRICE + 1 }),
      })
      await tab.press(undefined, amounts)
      expect(tab.wallet.asked).toBe(0)
      expect(chain.calls.sent).toBe(0)
    }
  })

  for (const rpc of ["accepted", "different signature", "lost response"] as const)
    test(`reports submission after one save and send, with ${rpc}`, async () => {
      const chain = testChain()
      const reply = Promise.withResolvers<void>()
      const send = chain.rpc.sendRawTransaction
      const sending = mock(async (bytes: Uint8Array) => {
        const signature = await send(bytes)
        await reply.promise
        if (rpc === "lost response") throw new TypeError("Failed to fetch")
        return rpc === "accepted" ? signature : "another signature"
      })
      chain.rpc.sendRawTransaction = sending
      const tab = await visit(chain)
      const saves = spyOn(tab.record, "open")
      await tab.press()
      await tab.press()
      expect(saves).toHaveBeenCalledTimes(1)
      expect(sending).toHaveBeenCalledTimes(1)
      expect(tab.wallet.asked).toBe(1)
      expect(tab.submissions).toHaveLength(1)
      const { submission, saved } = tab.submissions[0]!
      expect(saved).toMatchObject({ ticket: submission.ticket, signature: submission.signature })
      expect(submission.signedAt).toBeLessThanOrEqual(performance.now())
      expect(await Promise.race([submission.accepted, settle().then(() => "waiting")])).toBe(
        "waiting",
      )

      const follower = await visit(chain, tab.storage)
      expect(follower.submissions).toEqual([])
      expect(follower.wallet.asked).toBe(0)
      reply.resolve()
      expect(await submission.accepted).toBe(rpc === "accepted")
      expect(chain.calls.sent).toBe(1)
    })

  test("repeated presses during signature request save and send exactly one purchase", async () => {
    const tab = await visit()
    const signed = Promise.withResolvers<WalletSignature>()
    const saves = spyOn(tab.record, "open")
    const sign = tab.wallet.answer
    let bytes: Uint8Array | undefined
    tab.wallet.answer = (unsigned) => {
      bytes = unsigned
      return signed.promise
    }
    await tab.press()
    await tab.press()
    expect(tab.wallet.asked).toBe(1)
    expect(saves).toHaveBeenCalledTimes(0)
    signed.resolve(await sign(bytes!))
    await settle()
    await tab.press()
    expect(tab.wallet.asked).toBe(1)
    expect(saves).toHaveBeenCalledTimes(1)
    expect(tab.chain.calls.sent).toBe(1)
  })

  for (const leave of [false, true]) {
    test(`a 40-second wallet connection ${leave ? "ends after the buyer leaves" : "allows one purchase"}`, async () => {
      const clock = spyOn(performance, "now").mockReturnValue(0)
      try {
        const chain = testChain()
        const quote = spyOn(chain, "quote")
        const connection = Promise.withResolvers<"connected">()
        const tab = await visit(
          chain,
          memoryStorage(),
          { quote },
          {
            connectWallet(walletOpens) {
              walletOpens()
              return connection.promise
            },
          },
        )
        await tab.press()
        expect(tab.view().step).toBe("wallet")
        expect(quote).not.toHaveBeenCalled()
        clock.mockReturnValue(40_000)
        if (leave) tab.leave()
        connection.resolve("connected")
        await settle()
        expect(quote).toHaveBeenCalledTimes(leave ? 0 : 1)
        expect(tab.wallet.asked).toBe(leave ? 0 : 1)
        expect(chain.calls.sent).toBe(leave ? 0 : 1)
      } finally {
        clock.mockRestore()
      }
    })
  }

  test("a quote that comes back after preparation ends does not open the wallet", async () => {
    const clock = spyOn(performance, "now").mockReturnValue(0)
    try {
      const chain = testChain()
      let quoted = false
      const tab = await visit(chain, memoryStorage(), {
        async quote(request) {
          const answer = await chain.quote(request)
          quoted = true
          clock.mockReturnValue(PREPARE_MS + 1)
          return answer
        },
      })
      await tab.press()
      expect(quoted).toBe(true)
      expect(tab.wallet.asked).toBe(0)
      expect(chain.calls.sent).toBe(0)
      expect(tab.view().notice?.about).toBe("unreadable")
    } finally {
      clock.mockRestore()
    }
  })

  test("a signature refused by a lost connection lets the next press ask again", async () => {
    let connected = true
    const tab = await visit(testChain(), memoryStorage(), { canSign: async () => connected })
    tab.wallet.answer = async () => {
      connected = false
      return "walletDidNotSign"
    }
    await tab.press()
    expect(tab.connectionFailures).toEqual(["unavailable"])
    expect(tab.view().step).toBe("ready")
    expect(tab.record.read().open).toBeUndefined()
    connected = true
    tab.wallet.answer = tab.chain.sign
    await tab.press()
    expect(tab.wallet.asked).toBe(2)
    expect(tab.chain.calls.sent).toBe(1)
  })

  test("a wallet that disconnects while signing never sends or saves a purchase", async () => {
    let connected = true
    const tab = await visit(testChain(), memoryStorage(), { canSign: async () => connected })
    tab.wallet.answer = async (bytes) => {
      connected = false
      return tab.chain.sign(bytes)
    }
    await tab.press()
    expect(tab.wallet.asked).toBe(1)
    expect(tab.record.read().open).toBeUndefined()
    expect(tab.chain.calls.sent).toBe(0)
  })

  test("asks the wallet once, for the price on the page, and delivers the verified coin", async () => {
    const tab = await visit()
    let signed: Transaction | undefined
    tab.wallet.answer = async (bytes) => {
      signed = Transaction.from(bytes)
      return tab.chain.sign(bytes)
    }
    await tab.press()
    const [priority, verifier, purchase] = signed!.instructions
    expect(signed!.instructions).toHaveLength(3)
    expect(ComputeBudgetInstruction.decodeSetComputeUnitPrice(priority!).microLamports).toBe(1n)
    expect(verifier!.programId.equals(Ed25519Program.programId)).toBe(true)
    expect(purchase!.data.subarray(-168).readBigUInt64LE(104)).toBe(BigInt(PRICE))
    await tab.tick()
    expect(tab.view().step).toBe("drawing")
    const { position, signature } = await tab.chain.settle()
    await tab.tick()
    expect(tab.delivered).toHaveLength(1)
    expect(tab.delivered[0]).toMatchObject({
      serial: position,
      poolBefore: 100,
      buyer: tab.chain.buyer.toBase58(),
      signature,
    })
    expect(tab.view().step).toBe("ready")
    expect(tab.wallet.asked).toBe(1)
    expect(tab.chain.calls.sent).toBe(1)
    expect(tab.record.read()).toMatchObject({ results: [{ serial: position }] })
    expect(tab.record.read().open).toBeUndefined()
  })

  const answers: Record<string, (signed: Uint8Array) => { answer: unknown; memory: Uint8Array }> = {
    Uint8Array: (signed) => ({ answer: signed, memory: signed }),
    Buffer: (signed) => {
      const memory = Buffer.from(signed)
      return { answer: memory, memory }
    },
    ArrayBuffer: (signed) => {
      const memory = new Uint8Array(signed)
      return { answer: memory.buffer, memory }
    },
    SharedArrayBuffer: (signed) => {
      const memory = new Uint8Array(new SharedArrayBuffer(signed.length))
      memory.set(signed)
      return { answer: memory.buffer, memory }
    },
  }
  for (const [shape, answerAs] of Object.entries(answers))
    test(`sends the checked bytes even if the wallet rewrites its ${shape} afterwards`, async () => {
      let memory: Uint8Array | undefined
      const chain = testChain()
      const tab = await visit(chain, memoryStorage(), {
        // The last question before the send. The answer of the wallet has been checked by then.
        async canSign() {
          memory?.fill(0)
          return true
        },
      })
      let approved: Uint8Array | undefined
      tab.wallet.answer = async (bytes) => {
        const signed = await chain.sign(bytes)
        approved = Uint8Array.from(signed)
        const given = answerAs(signed)
        memory = given.memory
        return given.answer as WalletSignature
      }
      const send = chain.rpc.sendRawTransaction
      let sent: Uint8Array | undefined
      chain.rpc.sendRawTransaction = (raw) => {
        sent = Uint8Array.from(raw)
        return send(raw)
      }
      await tab.press()
      expect(memory!.every((byte) => byte === 0)).toBe(true)
      expect(sent).toEqual(approved!)
      expect(chain.calls.sent).toBe(1)
    })

  test("an external wallet that did not sign leaves a Devnet notice and sends nothing", async () => {
    const tab = await visit(testChain(), memoryStorage(), {
      signTransaction: async () => "walletDidNotSign",
    })
    await tab.press()
    expect(tab.view().spoken).toBe("")
    expect(tab.view().notice).toEqual({
      about: "walletDidNotSign",
      kind: "info",
      title: "You weren’t charged for the draw",
      detail:
        "Luster runs on Solana Devnet. If your wallet shows insufficient SOL, switch it to Devnet. If it has no Devnet option, sign in with email instead (this uses a separate account).",
      stays: true,
    })
    expect(tab.view().step).toBe("ready")
    expect(reported).not.toHaveBeenCalled()
    expect(tab.chain.calls.sent).toBe(0)
    expect(tab.record.read()).toEqual({ results: [], refunds: [] })
  })

  test("an embedded wallet error keeps the could-not-prepare notice", async () => {
    const tab = await visit()
    tab.wallet.answer = () => Promise.reject(new Error("Could not sign"))
    await tab.press()
    expect(tab.view()).toMatchObject({
      step: "unreadable",
      notice: {
        about: "unreadable",
        kind: "error",
        title: "Can’t check now",
        detail: "You weren’t charged for the draw.",
      },
    })
    expect(tab.chain.calls.sent).toBe(0)
  })

  test("a cancelled signature sends and saves nothing, and the next press starts anew", async () => {
    const tab = await visit()
    tab.wallet.answer = () => Promise.reject(new Error("User rejected"))
    await tab.press()
    expect(tab.view().notice).toBeNull()
    expect(tab.chain.calls.sent).toBe(0)
    expect(tab.record.read()).toEqual({ results: [], refunds: [] })
    tab.wallet.answer = tab.chain.sign
    await tab.press()
    expect(tab.wallet.asked).toBe(2)
    expect(tab.chain.calls.sent).toBe(1)
  })

  test("a failed signature leaves nothing to send or resume", async () => {
    const tab = await visit()
    tab.wallet.answer = () => Promise.reject(new Error("The wallet could not sign"))
    await tab.press(undefined, { price: PRICE, cost: COST })
    expect(tab.wallet.asked).toBe(1)
    expect(tab.wallet.hidden).toEqual([true])
    expect(tab.view().notice).toMatchObject({
      about: "unreadable",
      detail: "You weren’t charged for the draw.",
    })
    expect(tab.chain.calls.sent).toBe(0)
    expect(tab.record.read()).toEqual({ results: [], refunds: [] })
  })

  test("is saved before it is sent, and is not sent when it cannot be saved", async () => {
    const tab = await visit()
    const send = tab.chain.rpc.sendRawTransaction
    let savedFirst: string | undefined
    tab.chain.rpc.sendRawTransaction = async (raw) => {
      savedFirst = tab.record.read().open?.signature
      return send(raw)
    }
    await tab.press()
    expect(savedFirst).toBe(tab.record.read().open!.signature)

    const full = await visit(testChain(), memoryStorage(true))
    await full.press()
    expect(full.wallet.asked).toBe(1)
    expect(full.chain.calls.sent).toBe(0)
    expect(full.view().step).toBe("unreadable")
  })
})

describe("a wallet returns its own purchase instructions", () => {
  const budget = () => ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 })

  for (const extra of ["budget", "assertions", "both"] as const)
    test(`accepts ${extra}, saves the actual signature and resumes to the result`, async () => {
      const first = await visit()
      const { chain } = first
      let approved: Uint8Array
      first.wallet.answer = async (bytes) => {
        const tx = Transaction.from(bytes)
        if (extra !== "assertions") tx.instructions.splice(1, 0, budget())
        if (extra !== "budget") {
          tx.instructions.splice(1, 0, assertWalletLamports(Keypair.generate().publicKey))
          tx.add(assertWalletLamports(Keypair.generate().publicKey))
        }
        tx.sign(chain.wallet)
        approved = tx.serialize()
        expect(approved.length).toBeLessThanOrEqual(PACKET_DATA_SIZE)
        return approved
      }
      const send = chain.rpc.sendRawTransaction
      chain.rpc.sendRawTransaction = (raw) => {
        expect(Buffer.from(raw)).toEqual(Buffer.from(approved))
        expect(first.record.read().open?.signature).toBe(
          bs58.encode(Transaction.from(approved).signature!),
        )
        return send(raw)
      }
      await first.press()
      expect(first.wallet.asked).toBe(1)
      expect(chain.calls.sent).toBe(1)
      expect(reported).not.toHaveBeenCalled()
      first.leave()
      const second = await visit(chain, first.storage)
      await second.tick()
      expect(second.view().step).toBe("drawing")
      if (extra === "assertions") {
        await chain.refund()
        await second.tick()
        expect(second.view().step).toBe("refunding")
        await chain.claim()
        await second.tick()
        expect(second.record.read().refunds[0]?.paid).toBe(PRICE)
      } else {
        await chain.settle()
        await second.tick()
        expect(second.delivered).toHaveLength(1)
      }
      expect(second.record.read().open).toBeUndefined()
      expect(second.wallet.asked).toBe(0)
    })

  const other = Keypair.generate()
  type RefusalCase = [string, string, (tx: Transaction) => Message | void]
  const cases: RefusalCase[] = [
    [
      "changed amount",
      "wallet_instructions",
      (tx) => {
        const data = tx.instructions.at(-1)!.data
        data.writeBigUInt64LE(BigInt(PRICE + 1), data.length - 168 + 104)
      },
    ],
    [
      "changed account",
      "wallet_instructions",
      (tx) => {
        tx.instructions.at(-1)!.keys[1]!.pubkey = other.publicKey
      },
    ],
    [
      "changed role",
      "wallet_account_role",
      (tx) => {
        tx.instructions.at(-1)!.keys[1]!.isWritable = false
      },
    ],
    [
      "a role changed only in the message header",
      "wallet_account_role",
      (tx) => {
        const message = tx.compileMessage()
        message.header.numReadonlyUnsignedAccounts++
        return message
      },
    ],
    ...[other.publicKey, ecvrfConfigAddress(poolAddress)].map((account, index): RefusalCase => [
      index === 0 ? "a new writable key" : "a previously read-only key made writable",
      "wallet_account_role",
      (tx) => {
        const assertion = assertWalletLamports(account)
        assertion.keys[0]!.isWritable = true
        tx.add(assertion)
      },
    ]),
    [
      "changed blockhash",
      "wallet_blockhash",
      (tx) => {
        tx.recentBlockhash = bs58.encode(Buffer.alloc(32, 5))
      },
    ],
    [
      "changed fee payer",
      "wallet_fee_payer",
      (tx) => {
        tx.feePayer = other.publicKey
      },
    ],
    [
      "extra signer",
      "wallet_signers",
      (tx) => {
        const assertion = assertWalletLamports(other.publicKey)
        assertion.keys[0]!.isSigner = true
        tx.add(assertion)
      },
    ],
    [
      "removed instruction",
      "wallet_instructions",
      (tx) => {
        tx.instructions.pop()
      },
    ],
    [
      "duplicate purchase that exceeds the packet size",
      "wallet_malformed",
      (tx) => {
        tx.add(tx.instructions.at(-1)!)
      },
    ],
    [
      "duplicate verifier in place of the purchase",
      "wallet_instructions",
      (tx) => {
        tx.instructions[2] = tx.instructions[1]!
      },
    ],
    [
      "reordered instructions",
      "wallet_instructions",
      (tx) => {
        const [verifier, purchase] = tx.instructions.splice(-2)
        tx.add(purchase!, verifier!)
      },
    ],
    [
      "broken quote adjacency",
      "wallet_quote_order",
      (tx) => {
        tx.instructions.splice(-1, 0, budget())
      },
    ],
    [
      "an assertion between the quote check and the purchase",
      "wallet_quote_order",
      (tx) => {
        tx.instructions.splice(-1, 0, assertWalletLamports(tx.feePayer!))
      },
    ],
    [
      "added transfer",
      "wallet_program",
      (tx) => {
        tx.add(
          SystemProgram.transfer({
            fromPubkey: tx.feePayer!,
            toPubkey: other.publicKey,
            lamports: 1,
          }),
        )
      },
    ],
    [
      "a short extra purchase instruction",
      "wallet_instructions",
      (tx) => {
        tx.add(
          new TransactionInstruction({
            programId: gachaProgram,
            keys: [{ pubkey: tx.feePayer!, isSigner: false, isWritable: false }],
            data: Buffer.from([1, 2, 3]),
          }),
        )
      },
    ],
    [
      "an unused key",
      "wallet_malformed",
      (tx) => {
        const message = tx.compileMessage()
        message.accountKeys.push(other.publicKey)
        message.header.numReadonlyUnsignedAccounts++
        return message
      },
    ],
    [
      "a duplicate key used by an assertion",
      "wallet_malformed",
      (tx) => {
        const config = ecvrfConfigAddress(poolAddress)
        tx.add(assertWalletLamports(config))
        const message = tx.compileMessage()
        message.instructions.at(-1)!.accounts[0] = message.accountKeys.length
        message.accountKeys.push(config)
        message.header.numReadonlyUnsignedAccounts++
        return message
      },
    ],
    [
      "unknown program",
      "wallet_program",
      (tx) => {
        tx.add(
          new TransactionInstruction({
            programId: other.publicKey,
            keys: [],
            data: Buffer.from([1]),
          }),
        )
      },
    ],
    [
      "unknown budget instruction",
      "wallet_compute_budget",
      (tx) => {
        tx.add(
          new TransactionInstruction({
            programId: ComputeBudgetProgram.programId,
            keys: [],
            data: Buffer.from([255]),
          }),
        )
      },
    ],
    [
      "a deprecated budget instruction carrying an extra fee",
      "wallet_compute_budget",
      (tx) => {
        const data = Buffer.alloc(9)
        data.writeUInt32LE(300_000, 1)
        data.writeUInt32LE(1, 5)
        tx.add(
          new TransactionInstruction({
            programId: ComputeBudgetProgram.programId,
            keys: [],
            data,
          }),
        )
      },
    ],
    [
      "a zero compute unit limit",
      "wallet_compute_budget",
      (tx) => {
        tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 0 }))
      },
    ],
    [
      "an account on a budget instruction",
      "wallet_compute_budget",
      (tx) => {
        const instruction = budget()
        instruction.keys.push({ pubkey: tx.feePayer!, isSigner: false, isWritable: false })
        tx.add(instruction)
      },
    ],
    [
      "duplicate budget price",
      "wallet_compute_budget",
      (tx) => {
        tx.add(tx.instructions[0]!)
      },
    ],
    [
      "Lighthouse memory operation",
      "wallet_lighthouse",
      (tx) => {
        const instruction = assertWalletLamports(tx.feePayer!)
        instruction.data[0] = 0
        tx.add(instruction)
      },
    ],
    ...(
      [
        ["Lighthouse memory close", 1],
        ["an unknown Lighthouse instruction", 18],
      ] as const
    ).map(([name, tag]): RefusalCase => [
      name,
      "wallet_lighthouse",
      (tx) => {
        const instruction = assertWalletLamports(tx.feePayer!)
        instruction.data = Buffer.from([tag, 0, 0])
        tx.add(instruction)
      },
    ]),
    [
      "a Lighthouse assertion with an extra account",
      "wallet_lighthouse",
      (tx) => {
        const assertion = assertWalletLamports(tx.feePayer!)
        assertion.keys.push({ pubkey: other.publicKey, isSigner: false, isWritable: false })
        tx.add(assertion)
      },
    ],
    [
      "a second price above the fee cap",
      "wallet_compute_budget",
      (tx) => {
        tx.add(budget(), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000_000 }))
      },
    ],
    [
      "a wallet replacing the price",
      "wallet_priority_fee",
      (tx) => {
        tx.instructions[0] = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 2 })
      },
    ],
    [
      "removed price",
      "wallet_instructions",
      (tx) => {
        tx.instructions.shift()
      },
    ],
  ]
  const cannotCheck = {
    step: "unreadable",
    notice: {
      about: "unreadable",
      kind: "error",
      title: "Can’t check now",
      detail: "You weren’t charged for the draw.",
    },
  }
  const drawAgain = {
    step: "ready",
    notice: { about: "signatureTimeout", title: "You weren’t charged for the draw" },
  }
  for (const embedded of [false, true])
    for (const [name, reason, change] of cases)
      test(`refuses ${name} from ${embedded ? "the wallet Privy holds" : "an external wallet"} before saving or sending`, async () => {
        const tab = await visit(testChain(), memoryStorage(), { embeddedWallet: () => embedded })
        tab.wallet.answer = async (bytes) => {
          const tx = Transaction.from(bytes)
          const message = change(tx) ?? tx.compileMessage()
          const needsOther = message.accountKeys
            .slice(0, message.header.numRequiredSignatures)
            .some((key) => key.equals(other.publicKey))
          const signed = new VersionedTransaction(message)
          signed.sign([tab.chain.wallet, ...(needsOther ? [other] : [])])
          return signed.serialize()
        }
        await tab.press()
        expect(tab.chain.calls.sent).toBe(0)
        expect(tab.record.read().open).toBeUndefined()
        expect(tab.view()).toMatchObject(
          embedded && reason === "wallet_blockhash" ? drawAgain : cannotCheck,
        )
        expect(reported).toHaveBeenCalledTimes(1)
        expect(reported.mock.calls[0]?.[0]).toMatchObject({ message: reason })
      })

  test("refuses a wallet returning a valid v0 transaction with a version reason", async () => {
    const tab = await visit()
    tab.wallet.answer = async (bytes) => {
      const { feePayer, recentBlockhash, instructions } = Transaction.from(bytes)
      const message = new TransactionMessage({
        payerKey: feePayer!,
        recentBlockhash: recentBlockhash!,
        instructions,
      }).compileToV0Message()
      const signed = new VersionedTransaction(message)
      signed.sign([tab.chain.wallet])
      return signed.serialize()
    }
    await tab.press()
    expect(tab.chain.calls.sent).toBe(0)
    expect(tab.record.read().open).toBeUndefined()
    expect(reported.mock.calls[0]?.[0]).toMatchObject({ message: "wallet_version" })
  })

  test("refuses an invalid signature on otherwise valid instructions", async () => {
    const tab = await visit()
    tab.wallet.answer = async (bytes) => {
      const signed = await tab.chain.sign(bytes)
      signed[1] = signed[1]! ^ 1
      return signed
    }
    await tab.press()
    expect(tab.chain.calls.sent).toBe(0)
    expect(tab.record.read().open).toBeUndefined()
    expect(reported.mock.calls[0]?.[0]).toMatchObject({ message: "wallet_signature" })
  })

  test("refuses a signature count that differs from the message header", async () => {
    const tab = await visit()
    tab.wallet.answer = async (bytes) =>
      Buffer.concat([Buffer.of(0), Transaction.from(bytes).serializeMessage()])
    await tab.press()
    expect(tab.chain.calls.sent).toBe(0)
    expect(tab.record.read().open).toBeUndefined()
    expect(reported.mock.calls[0]?.[0]).toMatchObject({ message: "wallet_malformed" })
  })

  test("checks the actual wallet bytes before sending", async () => {
    const tab = await visit()
    tab.wallet.answer = async (bytes) => Buffer.concat([await tab.chain.sign(bytes), Buffer.of(0)])
    await tab.press()
    expect(tab.chain.calls.sent).toBe(0)
    expect(tab.record.read().open).toBeUndefined()
    expect(reported.mock.calls[0]?.[0]).toMatchObject({ message: "wallet_malformed" })
  })
})

describe("claimed and closed purchases", () => {
  test("a winner still sees the result after the sale proceeds were claimed", async () => {
    const tab = await visit()
    await tab.press()
    const result = await tab.chain.settle()
    await tab.chain.claim(new PublicKey(tab.chain.facts.treasury))
    await tab.tick()
    expect(tab.delivered[0]).toMatchObject({ serial: result.position })
  })

  test("shows a claimed win while an extra account read would still be pending", async () => {
    const tab = await visit()
    await tab.press()
    const result = await tab.chain.settle()
    await tab.chain.claim(new PublicKey(tab.chain.facts.treasury))
    const rpc = tab.chain.connection
    const readAccounts = rpc.getMultipleAccountsInfoAndContext.bind(rpc)
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof readAccounts>>>()
    rpc.getMultipleAccountsInfoAndContext = (addresses, options) =>
      typeof options === "object" && options.minContextSlot !== undefined
        ? pending.promise
        : readAccounts(addresses, options)
    try {
      await tab.tick()
      expect(tab.delivered[0]).toMatchObject({ serial: result.position })
    } finally {
      rpc.getMultipleAccountsInfoAndContext = readAccounts
      pending.resolve(await readAccounts([]))
    }
  })

  test("verifies an open draw without requesting a published copy", async () => {
    const tab = await visit()
    await tab.press()
    await tab.chain.settle()
    await tab.chain.claim(new PublicKey(tab.chain.facts.treasury))
    await tab.tick()
    const published = jest.fn(async () => ({ kind: "missing" }) as const)
    expect(
      await evidence.verifySavedProof(tab.chain.connection, tab.delivered[0]!, published),
    ).toBe("verified")
    expect(published).not.toHaveBeenCalled()
  })

  for (const cpi of [false, true]) {
    const path = cpi ? "CPI" : "direct"
    test(`an old saved purchase recovers a third-party close, settle and claim with a trailing byte (${path})`, async () => {
      const tab = await visit()
      const open = await tab.chain.startLegacy(PRICE)
      await tab.record.open(open)
      tab.leave()
      const options = { cpi, extraByte: true }
      const result = await tab.chain.settle(options)
      await tab.chain.claim(new PublicKey(tab.chain.facts.treasury), options)
      await tab.chain.close(options)
      const next = await visit(tab.chain, tab.storage)
      expect(next.delivered[0]).toMatchObject({
        serial: result.position,
        purchaseSignature: open.signature,
      })
      expect(next.wallet.asked).toBe(0)
    })

    test(`a third party's close, refund and claim with a trailing byte preserve the refund (${path})`, async () => {
      const tab = await visit()
      await tab.press()
      const options = { cpi, extraByte: true }
      await tab.chain.refund(options)
      const signature = await tab.chain.claim(undefined, options)
      await tab.chain.close(options)
      await tab.tick()
      expect(tab.view().notice).toMatchObject({ about: "refunded", signature })
    })
  }

  test("closed results with complete history skip the accounts and even an old saved copy hint", async () => {
    const tab = await visit()
    await tab.press()
    const open = tab.record.read().open!
    await tab.chain.settle()
    await tab.chain.claim(new PublicKey(tab.chain.facts.treasury))
    await tab.chain.close()
    await tab.tick()
    const result = { ...tab.delivered[0]!, closed: true }
    const { connection, rpc } = tab.chain
    const rejectAccounts = () => {
      throw new Error("Account reads are disabled")
    }
    rpc.getAccountInfo = rejectAccounts
    rpc.getAccountInfoAndContext = rejectAccounts
    rpc.getMultipleAccountsInfoAndContext = rejectAccounts
    const proof = await restoreEcvrfProof(connection, {
      ticket: new PublicKey(open.ticket),
      purchaseSignature: open.signature,
    })
    const published = jest.fn(async () => ({
      kind: "found" as const,
      proof: { ...proof, admission: { ...proof.admission, root: "00".repeat(32) } },
    }))
    expect(await evidence.verifySavedProof(connection, result, published)).toBe("verified")
    expect(published).not.toHaveBeenCalled()
  })

  test("SOL sent to both closed addresses does not hide a verified purchase result", async () => {
    const tab = await visit()
    await tab.press()
    const open = tab.record.read().open!
    const address = new PublicKey(open.ticket)
    const result = await tab.chain.settle()
    await tab.chain.claim(new PublicKey(tab.chain.facts.treasury))
    await tab.chain.close()
    const { connection, rpc } = tab.chain
    const proof = await restoreEcvrfProof(connection, {
      ticket: address,
      purchaseSignature: open.signature,
    })
    tab.leave()
    rpc.getSignaturesForAddress = async () => []
    const readAccounts = rpc.getMultipleAccountsInfoAndContext
    const record = ecvrfRecordAddress(address)
    rpc.getMultipleAccountsInfoAndContext = async (addresses) => {
      const response = await readAccounts(addresses)
      return {
        ...response,
        value: response.value.map((account, i) =>
          !account && (addresses[i]!.equals(address) || addresses[i]!.equals(record))
            ? {
                data: Buffer.alloc(0),
                owner: SystemProgram.programId,
                lamports: 1_000_000,
                executable: false,
                rentEpoch: 0,
              }
            : account,
        ),
      }
    }
    const next = await visit(tab.chain, tab.storage, {
      readPublished: async () => ({ kind: "found", proof }),
    })
    expect(next.delivered[0]).toMatchObject({
      serial: result.position,
      purchaseSignature: open.signature,
    })
    expect(next.wallet.asked).toBe(0)
  })

  test("a closed draw never verifies a changed copy when the purchase event is missing", async () => {
    const tab = await visit()
    await tab.press()
    const open = tab.record.read().open!
    await tab.chain.settle()
    await tab.chain.claim(new PublicKey(tab.chain.facts.treasury))
    await tab.chain.close()
    await tab.tick()
    const { connection, rpc } = tab.chain
    const proof = await restoreEcvrfProof(connection, {
      ticket: new PublicKey(open.ticket),
      purchaseSignature: open.signature,
    })
    const readTransaction = rpc.getTransaction.bind(rpc)
    rpc.getTransaction = async (signature) => {
      const tx = await readTransaction(signature)
      return signature === open.signature && tx?.meta
        ? { ...tx, meta: { ...tx.meta, logMessages: [] } }
        : tx
    }
    const published = jest.fn(async () => ({
      kind: "found" as const,
      proof: { ...proof, admission: { ...proof.admission, root: "00".repeat(32) } },
    }))
    const result = tab.delivered[0]!
    expect(await evidence.verifySavedProof(connection, result, published)).toBe("mismatch")
    expect(published).toHaveBeenCalledTimes(1)
    expect(
      await evidence.verifySavedProof(connection, result, async () => ({ kind: "found", proof })),
    ).toBe("verified")
  })

  for (const failure of ["public RPC returns 429", "the copy fetch times out at four seconds"]) {
    test(`the displayed proof stays unavailable when ${failure}`, async () => {
      const tab = await visit()
      await tab.press()
      const open = tab.record.read().open!
      await tab.chain.settle()
      await tab.chain.claim(new PublicKey(tab.chain.facts.treasury))
      await tab.chain.close()
      await tab.tick()
      const { connection, rpc } = tab.chain
      const result = tab.delivered[0]!
      const proof = await restoreEcvrfProof(connection, {
        ticket: new PublicKey(open.ticket),
        purchaseSignature: open.signature,
      })
      const limited = failure === "public RPC returns 429"
      if (limited)
        rpc.getTransaction = async () => {
          throw new Error("429 Too Many Requests")
        }
      else tab.chain.pruneHistory()

      const nativeTimeout = AbortSignal.timeout.bind(AbortSignal)
      const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
        nativeTimeout(ms === 4_000 ? 5 : ms),
      )
      let aborted = false
      const fetchCopy = mockProofFetch(async (_url, init) => {
        if (limited) return Response.json(proof)
        await new Promise<void>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              aborted = true
              reject(init.signal?.reason)
            },
            { once: true },
          )
        })
        throw new Error("Expected the proof request to time out")
      })
      try {
        expect(await evidence.verifySavedProof(connection, result)).toBe("unavailable")
        expect(fetchCopy).toHaveBeenCalledTimes(1)
        expect(fetchCopy.mock.calls[0]?.[0]).toBe(
          `/ecvrf-proofs/${clusters.devnet.genesisHash}/${clusters.devnet.programId}/${open.ticket}/${open.signature}.json`,
        )
        expect(timeout).toHaveBeenCalledWith(4_000)
        expect(aborted).toBe(!limited)
      } finally {
        fetchCopy.mockRestore()
        timeout.mockRestore()
      }
    })
  }
})

/** Answers `getTransaction` over JSON-RPC in one version. As a validator does, it refuses a version above the requested one. */
function serveVersion(chain: ReturnType<typeof testChain>, version: "legacy" | 0 | 1) {
  const answer = (signature: string, highest = -1) => {
    const tx = chain.transaction(signature)
    if (!tx) return { result: null }
    if (version !== "legacy" && version > highest)
      return {
        error: {
          code: -32015,
          message: `Transaction version (${version}) is not supported by the requesting client`,
        },
      }
    const message = {
      ...tx.transaction.message,
      ...(version === 0 && { addressTableLookups: [] }),
      ...(version === 1 && {
        transactionConfig: {
          priorityFee: null,
          computeUnitLimit: 200_000,
          loadedAccountsDataSizeLimit: null,
          heapSize: null,
        },
      }),
    }
    const meta = { ...tx.meta, loadedAddresses: { readonly: [], writable: [] } }
    return { result: { ...tx, version, meta, transaction: { ...tx.transaction, message } } }
  }
  const { connection } = chain
  const served = new Connection(connection.rpcEndpoint, {
    fetch: Object.assign(
      async (_url: unknown, init?: { body?: unknown }) => {
        const { id, params } = JSON.parse(String(init?.body)) as {
          id: string
          params: [string, { maxSupportedTransactionVersion?: number }?]
        }
        const reply = answer(params[0], params[1]?.maxSupportedTransactionVersion)
        return Response.json({ jsonrpc: "2.0", id, ...reply })
      },
      { preconnect: fetch.preconnect },
    ),
  })
  connection.getTransaction = served.getTransaction.bind(served) as Connection["getTransaction"]
}

for (const version of ["legacy", 0, 1] as const)
  describe(`transactions in version ${version}`, () => {
    /** The replies cross the JSON-RPC client, which takes longer than a call in memory. */
    const until = async (done: () => unknown) => {
      for (let i = 0; i < 50 && !done(); i++) await settle()
    }

    test("a purchase shows its result, and Proof verifies it before and after closing", async () => {
      const tab = await visit()
      const { chain } = tab
      serveVersion(chain, version)
      await tab.press()
      const { signature: purchaseSignature } = tab.record.read().open!
      const { position, signature } = await chain.settle()
      await tab.tick()
      await until(() => tab.delivered.length)
      expect(tab.delivered[0]).toMatchObject({ serial: position, signature, purchaseSignature })
      const published = jest.fn(async () => ({ kind: "missing" }) as const)
      const verify = () => evidence.verifySavedProof(chain.connection, tab.delivered[0]!, published)
      expect(await verify()).toBe("verified")
      await chain.claim(new PublicKey(chain.facts.treasury))
      await chain.close()
      expect(await verify()).toBe("verified")
      expect(published).not.toHaveBeenCalled()
    })

    test("a closed purchase recovers its result on the next visit", async () => {
      const tab = await visit()
      const { chain } = tab
      await tab.press()
      const { signature: purchaseSignature, ticket } = tab.record.read().open!
      tab.leave()
      const { position } = await chain.settle()
      await chain.claim(new PublicKey(chain.facts.treasury))
      await chain.close()
      serveVersion(chain, version)
      const proof = await restoreEcvrfProof(chain.connection, {
        ticket: new PublicKey(ticket),
        purchaseSignature,
      })
      expect(proof.outcome.settlement?.position).toBe(position)
      const next = await visit(chain, tab.storage)
      await until(() => next.delivered.length)
      expect(next.delivered[0]).toMatchObject({ serial: position, purchaseSignature })
      expect(next.record.read().open).toBeUndefined()
      expect(next.wallet.asked).toBe(0)
    })

    test("a closed refund recovers the transaction that paid it back", async () => {
      const tab = await visit()
      const { chain } = tab
      await tab.press()
      tab.leave()
      await chain.refund()
      const signature = await chain.claim()
      await chain.close()
      serveVersion(chain, version)
      const next = await visit(chain, tab.storage)
      await until(() => next.view().notice)
      expect(next.view().notice).toMatchObject({ about: "refunded", signature })
      expect(next.record.read().open).toBeUndefined()
      expect(next.wallet.asked).toBe(0)
    })
  })

describe("the quote", () => {
  type Quote = PurchaseChainOptions["quote"]
  const cases: Record<string, (chain: ReturnType<typeof testChain>) => Quote> = {
    "for another amount": (chain) => (request) =>
      chain.quote({ ...request, price: request.price + 1 }),
    "for another request": (chain) => (request) =>
      chain.quote({ ...request, requestId: "0".repeat(32) }),
    "for another buyer": () => (request) => testChainReady().then((other) => other.quote(request)),
    "that lasts too long": (chain) => (request) => chain.quote(request, { left: 121 }),
    "that has expired": (chain) => (request) => chain.quote(request, { left: 0 }),
    "with another signature": (chain) => async (request) => ({
      ...(await chain.quote(request)),
      signature: new Uint8Array(64).fill(1),
    }),
    "from another signer": (chain) => async (request) => {
      const issued = await chain.quote(request)
      const other = Keypair.generate()
      const signature = ed25519.sign(issued.quote, other.secretKey.slice(0, 32))
      return { ...issued, signature, quoteSigner: other.publicKey }
    },
    "that is refused": () => () => Promise.reject(new Error("No draw quote was issued")),
  }
  const testChainReady = async () => {
    const chain = testChain()
    await chain.ready()
    return chain
  }
  for (const [name, quote] of Object.entries(cases))
    test(`${name} never opens the wallet`, async () => {
      const chain = testChain()
      const tab = await visit(chain, memoryStorage(), { quote: quote(chain) })
      await tab.press()
      expect(tab.wallet.asked).toBe(0)
      expect(tab.steps()).not.toContain("wallet")
      expect(tab.view().step).toBe("unreadable")
    })

  test("is compared with the page on its own, before the SDK builds anything from it", async () => {
    const chain = await testChainReady()
    const requestId = "0123456789abcdef0123456789abcdef"
    const buyer = chain.buyer
    const issued = await chain.quote({ requestId, price: PRICE })
    const page = {
      buyer,
      ticket: machineTicket(poolAddress, buyer, Buffer.from(requestId, "hex")),
      price: PRICE,
      signer: chain.quoteSigner.publicKey,
    }
    expect(() => checkQuote(issued, page)).not.toThrow()
    const other = Keypair.generate().publicKey
    for (const change of [
      { buyer: other },
      { ticket: other },
      { price: PRICE + 1 },
      { signer: other },
      { signer: undefined },
    ])
      expect(() => checkQuote(issued, { ...page, ...change })).toThrow("differs from the purchase")
  })

  test("is judged by the server's clock, whatever the device says", async () => {
    for (const drift of [-600_000, 600_000]) {
      const clock = spyOn(Date, "now").mockReturnValue(1_800_000_000_000 + drift)
      const good = await visit()
      await good.press()
      expect(good.wallet.asked).toBe(1)
      const chain = testChain()
      const long = await visit(chain, memoryStorage(), {
        quote: (request) => chain.quote(request, { left: 121 }),
      })
      await long.press()
      expect(long.wallet.asked).toBe(0)
      clock.mockRestore()
    }
  })

  test("is a new one for every purchase", async () => {
    const chain = testChain()
    const requests: string[] = []
    const tab = await visit(chain, memoryStorage(), {
      quote(request) {
        requests.push(request.requestId)
        return chain.quote(request)
      },
    })
    chain.network.send = 6009
    await tab.press()
    await tab.press()
    expect(new Set(requests).size).toBe(2)
  })
})

describe("a purchase the program refuses", () => {
  test.each([
    [7005, "ready"],
    ["duplicate", "drawing"],
  ] as const)("the RPC wire message for %s leads to %s", async (failure, step) => {
    const tab = await visit()
    const send = tab.chain.rpc.sendRawTransaction
    let wireMessage: string | undefined
    const respond = async (...[, options]: Parameters<typeof fetch>) => {
      const body = options?.body
      if (typeof body !== "string") throw new Error("Expected a JSON-RPC request body")
      const { id, params } = JSON.parse(body)
      try {
        const result = await send(Buffer.from(params[0], "base64"))
        return Response.json({ jsonrpc: "2.0", id, result })
      } catch (error) {
        const rpcError = fixtureRpcError(error)
        wireMessage = rpcError.message
        return Response.json({ jsonrpc: "2.0", id, error: rpcError })
      }
    }
    const transport = new Connection("http://127.0.0.1:1", {
      fetch: Object.assign(respond, { preconnect: fetch.preconnect }),
    })
    tab.chain.rpc.sendRawTransaction = (raw) => transport.sendRawTransaction(raw)
    tab.chain.network.send = failure
    await tab.press()
    await tab.tick()
    expect(tab.view().step).toBe(step)
    if (failure === "duplicate") {
      expect(wireMessage).toBe(
        "Transaction simulation failed: This transaction has already been processed",
      )
      expect(tab.record.read().open?.signature).toBeDefined()
      expect(tab.view().notice).toBeNull()
    } else {
      expect(wireMessage).toBe("Transaction simulation failed: custom program error: 0x1b5d")
      expect(tab.record.read().open).toBeUndefined()
      expect(tab.view().notice?.title).toBe("You weren’t charged for the draw")
    }
  })

  test("before it is sent leaves nothing open", async () => {
    for (const code of [7005, 6009, 6012, 7003] as const) {
      const tab = await visit()
      tab.chain.network.send = code
      await tab.press()
      expect(tab.view()).toMatchObject({
        step: "ready",
        notice: { title: "You weren’t charged for the draw" },
      })
      expect(tab.record.read()).toEqual({ results: [], refunds: [] })
    }
  })

  test("shows the pool as it is now", async () => {
    for (const [change, step] of [
      [{ busy: true }, "busy"],
      [{ stock: 0n }, "soldOut"],
      [{ configured: false }, "notOpen"],
      [{ seeded: 99 }, "notOpen"],
    ] as const) {
      const tab = await visit()
      const send = tab.chain.rpc.sendRawTransaction
      tab.chain.rpc.sendRawTransaction = async (raw) => {
        await tab.chain.set(change)
        tab.chain.network.send = 7005
        return send(raw)
      }
      await tab.press()
      expect(tab.view().step).toBe(step)
      expect(tab.view().notice?.detail).toBe("A network fee may have been charged.")
    }
  })

  test("inside a block is told apart from one that is still on its way", async () => {
    const tab = await visit()
    const send = tab.chain.rpc.sendRawTransaction
    tab.chain.rpc.sendRawTransaction = async (raw) => {
      await tab.chain.refuseInBlock(raw)
      return ""
    }
    await tab.press()
    expect(tab.view().notice?.title).toBe("You weren’t charged for the draw")
    expect(tab.record.read()).toEqual({ results: [], refunds: [] })
    // It counts as a refusal, so the next one asks the buyer to check.
    tab.chain.rpc.sendRawTransaction = send
    tab.chain.network.send = 7005
    await tab.press()
    expect(tab.view().step).toBe("unreadable")
  })
})

describe("when nobody can tell whether it arrived", () => {
  test("an RPC error wrapped by web3.js does not prove whether it was sent", async () => {
    const tab = await visit()
    const send = tab.chain.rpc.sendRawTransaction
    tab.chain.rpc.sendRawTransaction = async (raw) => {
      await send(raw)
      throw new SendTransactionError({
        action: "simulate",
        signature: "",
        transactionMessage: "RPC service unavailable",
      })
    }
    await tab.press()
    expect(tab.record.read().open).toBeDefined()
    expect(tab.view().notice?.about).not.toBe("refused")
    await tab.chain.settle()
    await tab.tick()
    expect(tab.delivered).toHaveLength(1)
    expect(tab.wallet.asked).toBe(1)
  })

  test("the same purchase is read until it lands, without a second signature", async () => {
    const tab = await visit()
    tab.chain.network.send = "lostAnswer"
    await tab.press()
    await tab.tick()
    expect(tab.view().step).toBe("drawing")
    await tab.chain.settle()
    await tab.tick()
    expect(tab.delivered).toHaveLength(1)
    expect(tab.wallet.asked).toBe(1)
  })

  test("an RPC that says it already landed is not a refusal", async () => {
    const tab = await visit()
    tab.chain.network.send = "duplicate"
    await tab.press()
    await tab.tick()
    expect(tab.view().step).toBe("drawing")
    expect(tab.record.read().open).toBeDefined()
  })

  test("an expired purchase without accounts or a published copy lets the buyer draw again", async () => {
    const tab = await visit()
    tab.chain.network.send = "lost"
    await tab.press()
    tab.chain.pass({ blocks: 150, slots: 155 })
    await tab.tick()
    expect(tab.view().step).toBe("confirming")
    expect(tab.record.read().open).toBeDefined()
    tab.chain.pass({ blocks: 1, slots: 3 })
    await tab.tick()
    expect(tab.view().notice?.title).toBe("You weren’t charged for the draw")
    expect(tab.record.read()).toEqual({ results: [], refunds: [] })
    expect(tab.wallet.asked).toBe(1)
    await tab.press()
    expect(tab.wallet.asked).toBe(2)
  })

  test("a buyer can draw again an hour after an absent purchase when RPC history remains", async () => {
    const tab = await visit()
    tab.chain.network.send = "lost"
    await tab.press()
    tab.leave()
    tab.chain.pass({ slots: 9_000, blocks: 8_000 })
    const next = await visit(tab.chain, tab.storage)
    expect(next.view().notice?.title).toBe("You weren’t charged for the draw")
    expect(next.record.read().open).toBeUndefined()
    await next.press()
    expect(next.wallet.asked).toBe(1)
  })

  test("expired status and available ledger history cannot replace the public copy response", async () => {
    const tab = await visit()
    tab.chain.network.send = "lost"
    await tab.press()
    const { signature } = tab.record.read().open!
    tab.leave()
    tab.chain.pass({ slots: 9_000, blocks: 8_000 })
    let missing = false
    let reads = 0
    const next = await visit(tab.chain, tab.storage, {
      readPublished: async () => {
        reads++
        return { kind: missing ? "missing" : "unavailable" }
      },
    })
    expect(reads).toBeGreaterThan(0)
    expect(next.view().step).toBe("resultUnknown")
    expect(next.record.read().open?.signature).toBe(signature)
    await next.press()
    expect(next.wallet.asked).toBe(0)
    missing = true
    await next.check()
    expect(next.view().step).toBe("ready")
    expect(next.record.read().open).toBeUndefined()
  })

  test("a finalized open ticket tolerates one missing purchase transaction before showing a read error", async () => {
    const tab = await visit()
    await tab.press()
    await tab.tick()
    expect(tab.view().step).toBe("drawing")
    const { signature } = tab.record.read().open!
    const { rpc } = tab.chain
    const read = rpc.getTransaction.bind(rpc)
    rpc.getTransaction = async (value) => (value === signature ? null : read(value))
    await tab.tick()
    expect(tab.view().step).toBe("drawing")
    expect(tab.view().notice).toBeNull()
    await tab.tick()
    expect(tab.view().notice?.title).toBe("We can’t confirm the result yet")
    expect(tab.record.read().open?.signature).toBe(signature)
    const readAccounts = rpc.getMultipleAccountsInfoAndContext
    rpc.getMultipleAccountsInfoAndContext = async () => ({
      context: { slot: tab.chain.slot() - 1 },
      value: [null, null],
    })
    await tab.check()
    expect(tab.view()).toMatchObject({ step: "drawing", notice: null })
    rpc.getMultipleAccountsInfoAndContext = readAccounts
    rpc.getTransaction = read
    await tab.tick()
    expect(tab.view().step).toBe("drawing")
  })

  test("finality between account and signature reads waits for the draw to settle", async () => {
    const tab = await visit()
    await tab.press()
    const open = tab.record.read().open!
    const { rpc } = tab.chain
    const read = rpc.getMultipleAccountsInfoAndContext
    const staleReads = [true]
    const rereads: number[] = []
    rpc.getMultipleAccountsInfoAndContext = async (
      addresses,
      config?: { minContextSlot: number },
    ) => {
      if (staleReads.pop()) return { context: { slot: tab.chain.slot() - 1 }, value: [null, null] }
      if (config) rereads.push(config.minContextSlot)
      return read(addresses)
    }
    const {
      value: [status],
    } = await rpc.getSignatureStatuses([open.signature])
    await tab.tick()
    expect(["confirming", "drawing"]).toContain(tab.view().step)
    expect(tab.view().notice).toBeNull()
    expect(tab.steps()).not.toContain("resultUnknown")
    expect(rereads).toEqual([status!.slot])
    rpc.getMultipleAccountsInfoAndContext = read
    await tab.chain.settle()
    await tab.tick()
    expect(tab.delivered[0]?.purchaseSignature).toBe(open.signature)
  })

  test("one stale node response leaves a drawing purchase on its current step", async () => {
    const tab = await visit()
    await tab.press()
    await tab.tick()
    expect(tab.view().step).toBe("drawing")
    const { rpc } = tab.chain
    const open = tab.record.read().open!
    const read = rpc.getMultipleAccountsInfoAndContext
    const status = rpc.getSignatureStatuses
    rpc.getSignatureStatuses = async () => ({ context: { slot: tab.chain.slot() }, value: [null] })
    rpc.getMultipleAccountsInfoAndContext = async () => ({
      context: { slot: tab.chain.slot() - 1 },
      value: [null, null],
    })
    await tab.tick()
    expect(tab.view()).toMatchObject({ step: "drawing", notice: null })
    expect(tab.record.read().open?.signature).toBe(open.signature)
    rpc.getMultipleAccountsInfoAndContext = read
    rpc.getSignatureStatuses = status
    await tab.chain.settle()
    await tab.tick()
    expect(tab.delivered[0]?.purchaseSignature).toBe(open.signature)
  })

  test("one fully stale node cannot interrupt the drawing display", async () => {
    const tab = await visit()
    await tab.press()
    await tab.tick()
    expect(tab.view().step).toBe("drawing")
    const open = tab.record.read().open!
    const { rpc } = tab.chain
    const { getMultipleAccountsInfoAndContext, getSignatureStatuses, getSlot } = rpc
    const staleSlot = tab.chain.slot() - 1
    const fresh = { getMultipleAccountsInfoAndContext, getSignatureStatuses, getSlot }
    const stale = {
      getSlot: async () => staleSlot,
      getSignatureStatuses: async () => ({ context: { slot: staleSlot }, value: [null] }),
      getMultipleAccountsInfoAndContext: async () => ({
        context: { slot: staleSlot },
        value: [null, null],
      }),
    }
    Object.assign(rpc, stale)
    await tab.tick()
    expect(tab.view()).toMatchObject({ step: "drawing", notice: null })
    expect(tab.record.read().open?.signature).toBe(open.signature)
    Object.assign(rpc, fresh)
    await tab.tick()
    // A second isolated stale response still cannot show the notice.
    Object.assign(rpc, stale)
    await tab.tick()
    expect(tab.view().notice).toBeNull()
    Object.assign(rpc, fresh)
    await tab.chain.settle()
    await tab.tick()
    expect(tab.delivered[0]?.purchaseSignature).toBe(open.signature)
  })

  test("a refund appears once the RPC lists the closure transaction", async () => {
    const tab = await visit()
    await tab.press()
    await tab.tick()
    const open = tab.record.read().open!
    await tab.chain.refund()
    const refundSignature = await tab.chain.claim()
    await tab.chain.close()
    const { rpc } = tab.chain
    tab.leave()
    const history = rpc.getSignaturesForAddress
    rpc.getSignaturesForAddress = async () => []
    const next = await visit(tab.chain, tab.storage, {
      readPublished: async () => ({ kind: "unavailable" }),
    })
    expect(next.record.read().open?.signature).toBe(open.signature)
    expect(next.view()).toMatchObject({ step: "confirming", notice: null })
    rpc.getSignaturesForAddress = history
    await next.tick()
    expect(next.view().notice).toMatchObject({ about: "refunded", signature: refundSignature })
    expect(next.record.read().open).toBeUndefined()
  })

  /** Closed after its refund, where the history lacks the closure and only the published copy can restore it. */
  async function refundWithoutClosure(
    pay: (chain: ReturnType<typeof testChain>) => Promise<string> = (chain) => chain.claim(),
  ) {
    const tab = await visit()
    await tab.press()
    await tab.tick()
    const { chain, storage } = tab
    const open = tab.record.read().open!
    const decision = await chain.refund()
    const payout = await pay(chain)
    const closure = await chain.close()
    const proof = await restoreEcvrfProof(chain.connection, {
      ticket: new PublicKey(open.ticket),
      purchaseSignature: open.signature,
    })
    tab.leave()
    const { rpc } = chain
    const history = rpc.getSignaturesForAddress
    rpc.getSignaturesForAddress = async (...request) =>
      (await history(...request)).filter(({ signature }) => signature !== closure)
    return {
      chain,
      rpc,
      open,
      decision,
      payout,
      proof,
      comeBack: (
        copy: () => EcvrfProof = () => proof,
        change: Partial<PurchaseChainOptions> = {},
      ) =>
        visit(chain, storage, {
          readPublished: async () => ({ kind: "found", proof: copy() }),
          ...change,
        }),
    }
  }

  const savedRefund = (
    { ticket, signature: purchaseSignature }: OpenPurchase,
    payout?: string,
  ) => ({
    ticket,
    paid: PRICE,
    at: expect.any(Number),
    purchaseSignature,
    ...(payout && { signature: payout }),
  })

  test.each(["direct", "CPI"])(
    "a refund restored from its copy links the transaction that paid it back (%s)",
    async (path) => {
      const { open, decision, payout, comeBack } = await refundWithoutClosure((chain) =>
        chain.claim(undefined, { cpi: path === "CPI", extraByte: true }),
      )
      const next = await comeBack()
      expect(payout).not.toBe(decision)
      expect(next.view().notice).toMatchObject({
        about: "refunded",
        title: "0.00012 SOL returned",
        signature: payout,
      })
      expect(next.record.read()).toEqual({ results: [], refunds: [savedRefund(open, payout)] })
      expect(next.wallet.asked).toBe(0)
    },
  )

  test("a refund restored from its copy links a version 1 transaction that paid it back", async () => {
    const { rpc, open, payout, comeBack } = await refundWithoutClosure()
    const read = rpc.getTransaction.bind(rpc)
    rpc.getTransaction = async (
      signature: string,
      options?: { maxSupportedTransactionVersion?: number },
    ) => {
      if (signature === payout && !options?.maxSupportedTransactionVersion)
        throw new SolanaJSONRPCError({ code: -32015, message: "Transaction version (1)" })
      return read(signature)
    }
    const next = await comeBack()
    expect(next.view().notice).toMatchObject({ about: "refunded", signature: payout })
    expect(next.record.read().refunds).toEqual([savedRefund(open, payout)])
  })

  type Refund = Awaited<ReturnType<typeof refundWithoutClosure>>
  const unreadablePayouts: Record<string, (refund: Refund) => void> = {
    "an empty history": ({ rpc }) => {
      rpc.getSignaturesForAddress = async () => []
    },
    "a history without the payout": ({ rpc, payout }) => {
      const history = rpc.getSignaturesForAddress
      rpc.getSignaturesForAddress = async (...request) =>
        (await history(...request)).filter(({ signature }) => signature !== payout)
    },
    "a history that fails after the first read": ({ rpc }) => {
      let reads = 0
      rpc.getSignaturesForAddress = async () => {
        if (reads++) throw new Error("503")
        return []
      }
    },
    "a missing payout transaction": ({ rpc, payout }) => {
      const read = rpc.getTransaction.bind(rpc)
      rpc.getTransaction = async (signature) => (signature === payout ? null : read(signature))
    },
  }
  async function expectNoLink({ open, comeBack }: Refund) {
    const next = await comeBack()
    const { notice } = next.view()
    expect(notice).toMatchObject({ about: "refunded", title: "0.00012 SOL returned" })
    expect(notice?.signature).toBeUndefined()
    const { open: left, refunds } = next.record.read()
    expect(left).toBeUndefined()
    expect(refunds).toEqual([savedRefund(open)])
    expect(refunds[0]).not.toHaveProperty("signature")
  }
  for (const [name, hide] of Object.entries(unreadablePayouts))
    test(`a restored refund keeps its amount and links nothing with ${name}`, async () => {
      const refund = await refundWithoutClosure()
      hide(refund)
      await expectNoLink(refund)
    })

  const stranger = Keypair.generate().publicKey
  type Other = {
    signature: string
    slot: number
    instruction: TransactionInstruction
    err?: unknown
    /** What the history says of it, if not what the transaction itself says. */
    listedErr?: unknown
    /** The signature on the transaction the RPC answers with. */
    signed?: string
  }
  /** Lists more transactions of the ticket. One that shares its slot with a transaction of the draw is the newer one. */
  function listAlso({ rpc }: Refund, others: Other[]) {
    const history = rpc.getSignaturesForAddress
    rpc.getSignaturesForAddress = async (...request) =>
      [
        ...others.map(({ signature, slot, err = null, listedErr = err }) => ({
          signature,
          slot,
          err: listedErr,
        })),
        ...(await history(...request)),
      ].sort((a, b) => b.slot - a.slot)
    const read = rpc.getTransaction.bind(rpc)
    rpc.getTransaction = async (asked) => {
      const other = others.find(({ signature }) => signature === asked)
      if (!other) return read(asked)
      const { signature, slot, instruction, err = null, signed = signature } = other
      const message = new Transaction({
        feePayer: stranger,
        blockhash: bs58.encode(Buffer.alloc(32, 9)),
        lastValidBlockHeight: 1,
      })
        .add(instruction)
        .compileMessage()
      return {
        slot,
        meta: { err, innerInstructions: [], logMessages: [] },
        transaction: { message, signatures: [signed] },
      }
    }
  }

  const failure = { InstructionError: [0, { Custom: 6000 }] }
  /** Each differs from the payout in one thing, and only the check of that thing tells them apart. */
  const lookalikes: Record<
    string,
    Partial<Other> & {
      program?: PublicKey
      name?: string
      /** The position of the account that is a stranger's. */
      account?: number
      beforeDecision?: true
    }
  > = {
    "another program": { program: stranger },
    "another instruction": { name: "refund_ecvrf" },
    "another pool": { account: 0 },
    "another ticket": { account: 1 },
    "another buyer": { account: 2 },
    "another recipient": { account: 3 },
    "a token mint": { account: 4 },
    "a failed transaction": { err: failure, listedErr: null },
    "a transaction the history lists as failed": { listedErr: failure },
    "a slot before the refund was decided": { beforeDecision: true },
    "another signature on the answer": { signed: "another" },
  }
  for (const [name, { program, name: called, account, beforeDecision, ...other }] of Object.entries(
    lookalikes,
  ))
    test(`an earlier claim with ${name} is not taken for the payout`, async () => {
      const refund = await refundWithoutClosure()
      const { open, payout, proof, comeBack } = refund
      const buyer = new PublicKey(proof.admission.buyer)
      const accounts = [poolAddress, new PublicKey(open.ticket), buyer, buyer, gachaProgram]
      if (account !== undefined) accounts[account] = stranger
      const { discriminator } = idl.instructions.find(
        (ix) => ix.name === (called ?? "claim_payment"),
      )!
      listAlso(refund, [
        {
          signature: "lookalike",
          slot: proof.outcome.slot - (beforeDecision ? 1 : 0),
          instruction: new TransactionInstruction({
            programId: program ?? gachaProgram,
            keys: accounts.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })),
            data: Buffer.from(discriminator),
          }),
          ...other,
        },
      ])
      const next = await comeBack()
      expect(next.view().notice).toMatchObject({ about: "refunded", signature: payout })
      expect(next.record.read().refunds).toEqual([savedRefund(open, payout)])
    })

  // The decision itself is the first of the 20 transactions that are read, oldest first.
  test.each([
    { earlier: 18, later: 20, linked: true },
    { earlier: 19, later: 0, linked: false },
  ])(
    "with $earlier transfers before the payout and $later after it, linking it is $linked",
    async ({ earlier, later, linked }) => {
      const refund = await refundWithoutClosure()
      const { open, payout, proof, comeBack } = refund
      const instruction = SystemProgram.transfer({
        fromPubkey: stranger,
        toPubkey: new PublicKey(open.ticket),
        lamports: 1,
      })
      const decided = proof.outcome.slot
      listAlso(
        refund,
        Array.from({ length: earlier + later }, (_, index) => ({
          signature: `transfer ${index}`,
          slot: index < earlier ? decided : decided + 1,
          instruction,
        })),
      )
      if (!linked) return expectNoLink(refund)
      const next = await comeBack()
      expect(next.view().notice).toMatchObject({ about: "refunded", signature: payout })
    },
  )

  test("the search for the payout asks for nothing more once its time is over", async () => {
    const refund = await refundWithoutClosure()
    const { rpc, decision } = refund
    const history = rpc.getSignaturesForAddress
    const read = rpc.getTransaction.bind(rpc)
    const asked: string[] = []
    let searches = 0
    const clock = spyOn(performance, "now").mockReturnValue(0)
    rpc.getSignaturesForAddress = (...request) => {
      searches++
      return history(...request)
    }
    rpc.getTransaction = async (signature) => {
      // The first search is for the closure, the second for the payout.
      if (searches === 2) {
        asked.push(signature)
        clock.mockReturnValue(evidence.PAYOUT_READ_MS)
      }
      return read(signature)
    }
    try {
      await expectNoLink(refund)
      expect(asked).toEqual([decision])
    } finally {
      clock.mockRestore()
    }
  })

  test.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])("tabs follow the same completed purchase (%s, %s)", async (firstLink, secondLink) => {
    const { rpc, open, payout, proof, comeBack } = await refundWithoutClosure()
    let copy: EcvrfProof = {
      ...proof,
      admission: { ...proof.admission, amount: String(PRICE + 1) },
    }
    const first = await comeBack(() => copy)
    const second = await comeBack(() => copy)
    copy = proof
    const history = rpc.getSignaturesForAddress
    rpc.getSignaturesForAddress = firstLink ? history : async () => []
    await first.tick()
    expect(first.view().notice?.signature).toBe(firstLink ? payout : undefined)
    expect(first.record.read().refunds).toEqual([savedRefund(open, firstLink ? payout : undefined)])
    rpc.getSignaturesForAddress = secondLink ? history : async () => []
    await second.tick()
    expect(second.view().notice).toMatchObject({ about: "refunded" })
    expect(second.view().notice?.signature).toBe(secondLink ? payout : undefined)
    expect(second.record.read().refunds).toEqual([
      savedRefund(open, firstLink || secondLink ? payout : undefined),
    ])
  })

  test("a payout read that never answers still tells the restored refund", async () => {
    const { chain, comeBack } = await refundWithoutClosure()
    let reads = 0
    let aborted = 0
    jest.useFakeTimers()
    try {
      const next = await comeBack(undefined, {
        readConnection: ({ signal }) =>
          Object.assign(Object.create(chain.connection) as Connection, {
            getSignaturesForAddress(...request: Parameters<Connection["getSignaturesForAddress"]>) {
              if (reads++ === 0) return chain.connection.getSignaturesForAddress(...request)
              return new Promise((_, reject) =>
                signal.addEventListener(
                  "abort",
                  () => {
                    aborted++
                    reject(signal.reason)
                  },
                  { once: true },
                ),
              )
            },
          }),
      })
      jest.advanceTimersByTime(evidence.PAYOUT_READ_MS - 1)
      await settle()
      expect(aborted).toBe(0)
      jest.advanceTimersByTime(1)
      await settle()
      expect(reads).toBe(2)
      expect(aborted).toBe(1)
      expect(next.view().notice).toMatchObject({ about: "refunded", title: "0.00012 SOL returned" })
      expect(next.view().notice?.signature).toBeUndefined()
      expect(next.record.read().refunds).toHaveLength(1)
    } finally {
      jest.useRealTimers()
    }
  })

  test.each(["wrong buyer", "wrong amount", "wrong refund transaction"] as const)(
    "a refund copy with a %s ends nothing until a verified one arrives",
    async (change) => {
      const { open, payout, proof, comeBack } = await refundWithoutClosure()
      const { admission, outcome } = proof
      let copy: EcvrfProof = {
        "wrong buyer": {
          ...proof,
          admission: { ...admission, buyer: PublicKey.default.toBase58() },
        },
        "wrong amount": { ...proof, admission: { ...admission, amount: String(PRICE + 1) } },
        "wrong refund transaction": {
          ...proof,
          outcome: { ...outcome, signature: open.signature },
        },
      }[change]
      const next = await comeBack(() => copy)
      expect(next.record.read().open?.signature).toBe(open.signature)
      expect(next.record.read().refunds).toEqual([])
      expect(next.view().notice?.about).not.toBe("refunded")
      copy = proof
      await next.tick()
      expect(next.view().notice).toMatchObject({ about: "refunded", signature: payout })
      expect(next.record.read().refunds).toEqual([savedRefund(open, payout)])
      expect(next.record.read().open).toBeUndefined()
      expect(next.wallet.asked).toBe(0)
    },
  )

  test("a missing published copy cannot clear a purchase while its proof account remains", async () => {
    const tab = await visit()
    tab.chain.network.send = "lost"
    await tab.press()
    const open = tab.record.read().open!
    tab.leave()
    tab.chain.pass({ slots: 200, blocks: 151 })
    const proofAccount = ecvrfRecordAddress(new PublicKey(open.ticket))
    const { rpc } = tab.chain
    const remaining = await rpc.getAccountInfo(poolAddress)
    expect(remaining).not.toBeNull()
    const read = rpc.getMultipleAccountsInfoAndContext
    rpc.getMultipleAccountsInfoAndContext = async (
      addresses,
      config?: { minContextSlot: number },
    ) => {
      const response = await read(addresses)
      if (config?.minContextSlot !== undefined)
        response.value = addresses.map((address, index) =>
          address.equals(proofAccount) ? remaining : (response.value[index] ?? null),
        )
      return response
    }
    const next = await visit(tab.chain, tab.storage, {
      readPublished: async () => ({ kind: "missing" }),
    })
    expect(next.record.read().open?.signature).toBe(open.signature)
    await next.press()
    expect(next.wallet.asked).toBe(0)
  })

  test("a saved purchase with unknown history can draw again after proof changes from 503 to 404", async () => {
    const tab = await visit()
    tab.chain.network.send = "lost"
    await tab.press()
    const open = tab.record.read().open!
    tab.leave()
    tab.chain.pass({ slots: 9_000, blocks: 8_000 })
    let status = 503
    let html = false
    const fetchCopy = mockProofFetch(async () =>
      html
        ? new Response("<!doctype html>", { status, headers: { "content-type": "text/html" } })
        : new Response(null, { status, headers: { "cache-control": "no-store" } }),
    )
    try {
      const next = await visit(tab.chain, tab.storage, {
        readPublished: evidence.fetchPublishedProof,
      })
      expect(next.view().notice?.title).toBe("We can’t confirm the result yet")
      expect(next.record.read().open?.signature).toBe(open.signature)
      await next.press()
      expect(next.wallet.asked).toBe(0)
      status = 404
      html = true
      await next.check()
      expect(next.record.read().open?.signature).toBe(open.signature)
      expect(next.view().notice?.title).toBe("We can’t confirm the result yet")
      html = false
      await next.check()
      expect(next.view().notice?.title).toBe("You weren’t charged for the draw")
      expect(next.record.read().open).toBeUndefined()
      await next.press()
      expect(next.wallet.asked).toBe(1)
    } finally {
      fetchCopy.mockRestore()
    }
  })

  for (const recordFormat of ["current", "legacy"]) {
    test(`a closed ${recordFormat} purchase with a matching published copy keeps its record without verification history`, async () => {
      const tab = await visit()
      if (recordFormat === "current") await tab.press()
      const open =
        recordFormat === "current" ? tab.record.read().open! : await tab.chain.startLegacy(PRICE)
      await tab.record.open({ ...open, confirmed: undefined })
      tab.leave()
      await tab.chain.settle()
      await tab.chain.claim(new PublicKey(tab.chain.facts.treasury))
      await tab.chain.close()
      const proof = await restoreEcvrfProof(tab.chain.connection, {
        ticket: new PublicKey(open.ticket),
        purchaseSignature: open.signature,
      })
      tab.chain.pruneHistory()
      tab.chain.pass({ slots: 9_000, blocks: 8_000 })
      let copy: unknown = { ...proof, admission: { ...proof.admission, signature: "wrong" } }
      const fetchCopy = mockProofFetch(async () => Response.json(copy))
      try {
        const next = await visit(tab.chain, tab.storage, {
          readPublished: evidence.fetchPublishedProof,
        })
        expect(next.view().notice?.title).toBe("We can’t confirm the result yet")
        expect(next.record.read().open?.signature).toBe(open.signature)
        await next.press()
        expect(next.wallet.asked).toBe(0)
        copy = proof
        await next.check()
        expect(next.view().notice?.title).toBe("We can’t confirm the result yet")
        await next.check()
        expect(next.view()).toMatchObject({
          step: "resultUnknown",
          notice: { title: "Purchase confirmed. Result unavailable.", signature: open.signature },
        })
        expect(next.record.read().open).toMatchObject({
          signature: open.signature,
          confirmed: true,
        })
        await next.press()
        expect(next.wallet.asked).toBe(0)
      } finally {
        fetchCopy.mockRestore()
      }
    })
  }

  test("a finalized purchase without a recoverable result is still a purchase", async () => {
    const tab = await visit()
    await tab.press()
    const open = tab.record.read().open!
    tab.chain.removePurchaseAccounts()
    const { rpc } = tab.chain
    const read = rpc.getMultipleAccountsInfoAndContext
    const {
      value: [status],
    } = await rpc.getSignatureStatuses([open.signature])
    const checked: number[] = []
    rpc.getMultipleAccountsInfoAndContext = async (
      addresses,
      config?: { minContextSlot: number },
    ) => {
      const answer = await read(addresses)
      if (config?.minContextSlot === status?.slot) {
        expect(answer.value).toEqual([null, null])
        checked.push(config!.minContextSlot)
      }
      return answer
    }
    await tab.tick()
    expect(checked).toEqual([status!.slot])
    expect(tab.view().notice).toBeNull()
    await tab.tick()
    expect(tab.view().notice?.title).toBe("Purchase confirmed. Result unavailable.")
    expect(tab.record.read().open).toMatchObject({ signature: open.signature, confirmed: true })
    expect(tab.chain.calls.sent).toBe(1)
  })

  test("a confirmed purchase survives a reload after both accounts and history disappear", async () => {
    const tab = await visit()
    await tab.press()
    await tab.tick()
    expect(tab.view().step).toBe("drawing")
    const signature = tab.record.read().open!.signature
    tab.leave()
    await tab.chain.settle()
    await tab.chain.claim(new PublicKey(tab.chain.facts.treasury))
    await tab.chain.close()
    tab.chain.pruneHistory()
    tab.chain.pass({ blocks: 200 })
    const next = await visit(tab.chain, tab.storage, {
      readPublished: async () => ({ kind: "missing" }),
    })
    expect(next.view()).toMatchObject({ step: "confirming", notice: null })
    await next.tick()
    expect(next.view()).toMatchObject({
      step: "resultUnknown",
      notice: { title: "Purchase confirmed. Result unavailable.", signature },
    })
    expect(next.record.read().open?.signature).toBe(signature)
    next.leave()
    const returned = await visit(tab.chain, tab.storage)
    expect(returned.view()).toMatchObject({ step: "confirming", notice: null })
    await returned.tick()
    expect(returned.view()).toMatchObject({
      step: "resultUnknown",
      notice: { title: "Purchase confirmed. Result unavailable.", signature },
    })
    await returned.press()
    expect(returned.wallet.asked).toBe(0)
    expect(returned.record.read().open?.signature).toBe(signature)
    expect(returned.view().notice?.signature).toBe(signature)
  })

  test("an unobserved purchase remains open when RPC history no longer covers its lifetime", async () => {
    const tab = await visit()
    const open = await tab.chain.startLegacy(PRICE)
    await tab.record.open(open)
    tab.leave()
    await tab.chain.settle()
    await tab.chain.claim(new PublicKey(tab.chain.facts.treasury))
    await tab.chain.close()
    tab.chain.pruneHistory()
    tab.chain.pass({ slots: 205, blocks: 200 })
    const fetchCopy = mockProofFetch(async () => new Response(null, { status: 503 }))
    try {
      const next = await visit(tab.chain, tab.storage, {
        readPublished: evidence.fetchPublishedProof,
      })
      expect(next.view()).toMatchObject({
        step: "resultUnknown",
        notice: { title: "We can’t confirm the result yet", signature: open.signature },
      })
      expect(next.record.read().open).toMatchObject({ signature: open.signature })
      expect(next.record.read().open?.confirmed).toBeUndefined()
      await next.press()
      expect(next.wallet.asked).toBe(0)
    } finally {
      fetchCopy.mockRestore()
    }
  })

  test("a written-off history window still recovers a verified published result", async () => {
    const tab = await visit()
    const open = await tab.chain.startLegacy(PRICE)
    await tab.record.open(open)
    tab.leave()
    const { position } = await tab.chain.settle()
    const proof = await readEcvrfProof(tab.chain.connection, {
      ticket: new PublicKey(open.ticket),
      purchaseSignature: open.signature,
    })
    tab.chain.removePurchaseAccounts()
    tab.chain.pass({ slots: 205, blocks: 200 })
    // The RPC cannot attest to complete history or supply the close, but it can read the two signed transactions.
    tab.chain.rpc.getSignatureStatuses = async () => ({
      context: { slot: tab.chain.slot() },
      value: [null],
    })
    const next = await visit(tab.chain, tab.storage, {
      readPublished: async (ticket, signature) => {
        expect(ticket).toBe(open.ticket)
        expect(signature).toBe(open.signature)
        return { kind: "found", proof }
      },
    })
    expect(next.delivered[0]).toMatchObject({ serial: position, purchaseSignature: open.signature })
    expect(next.record.read().open).toBeUndefined()
    expect(next.wallet.asked).toBe(0)
  })

  test("a signature that appeared during the expiry check keeps the purchase open", async () => {
    const tab = await visit()
    tab.chain.network.send = "lost"
    await tab.press()
    tab.chain.pass({ blocks: 151 })
    const { rpc } = tab.chain
    const status = rpc.getSignatureStatuses
    let first = true
    rpc.getSignatureStatuses = async (signatures) => {
      const { context, value } = await status(signatures)
      if (first) {
        first = false
        return { context, value }
      }
      return {
        context,
        value: [{ confirmationStatus: "finalized", err: null, slot: context.slot }],
      }
    }
    await tab.tick()
    expect(tab.view().step).toBe("confirming")
    expect(tab.view().notice).toBeNull()
    expect(tab.record.read().open).toBeDefined()
  })

  test("a failed read never looks like an ending", async () => {
    const tab = await visit()
    await tab.press()
    tab.chain.rpc.getMultipleAccountsInfoAndContext = () => Promise.reject(new Error("429"))
    await tab.tick()
    await tab.tick()
    expect(tab.view()).toMatchObject({
      step: "resultUnknown",
      notice: { title: "We can’t confirm the result yet" },
    })
    await tab.check()
    expect(tab.view().step).toBe("resultUnknown")
    expect(tab.wallet.asked).toBe(1)
  })
})

describe("a purchase that is not completed in time", () => {
  test("a settlement just before its deadline is still the result when read after the deadline", async () => {
    const tab = await visit()
    await tab.press()
    await tab.tick()
    await tab.chain.settle({ after: 95 })
    tab.chain.pass({ slots: 2 })
    await tab.tick()
    expect(tab.steps()).not.toContain("refunding")
    expect(tab.delivered).toHaveLength(1)
  })

  test("is refunded with what it paid, and ends only when the money is back", async () => {
    const tab = await visit()
    await tab.press()
    tab.chain.pass({ slots: 96 })
    await tab.tick()
    expect(tab.view()).toMatchObject({
      step: "refunding",
      notice: { title: "Returning 0.00012 SOL" },
    })
    await tab.chain.refund()
    await tab.tick()
    expect(tab.view().step).toBe("refunding")
    const signature = await tab.chain.claim()
    await tab.tick()
    expect(tab.view()).toMatchObject({
      step: "ready",
      notice: {
        title: "0.00012 SOL returned",
        signature,
      },
    })
    expect(tab.delivered).toEqual([])
    expect(tab.record.read()).toEqual({
      results: [],
      refunds: [
        {
          ticket: expect.any(String),
          paid: PRICE,
          at: expect.any(Number),
          signature,
          purchaseSignature: expect.any(String),
        },
      ],
    })
    expect(tab.wallet.asked).toBe(1)
  })
})

describe("coming back", () => {
  test("a stale tab draws anew after another tab shows its saved result", async () => {
    const chain = testChain()
    const old = await visit(chain, memoryStorage(), {}, {}, false)
    await old.press()
    await chain.settle()
    await old.tick()
    expect(old.delivered).toHaveLength(1)

    const current = await visit(chain, old.storage)
    expect(current.delivered).toEqual(old.delivered)
    expect(old.record.read().open).toBeUndefined()
    await old.press()
    expect(old.delivered).toHaveLength(1)
    expect(old.wallet.asked).toBe(2)
    expect(old.record.read().open?.ticket).not.toBe(old.delivered[0]!.ticket)
  })

  test("an unseen result follows the same wallet across reloads and tabs without paying again", async () => {
    const chain = testChain()
    const storage = memoryStorage()
    const first = await visit(chain, storage, {}, {}, false)
    await first.press()
    const purchase = first.record.read().open!
    await chain.settle()
    await first.tick()
    expect(first.delivered).toHaveLength(1)
    expect(first.record.read().open).toEqual(purchase)
    first.leave()

    const otherWallet = await visit(testChain({ buyer: Keypair.generate().publicKey }), storage)
    expect(otherWallet.delivered).toEqual([])

    const second = await visit(chain, storage, {}, {}, false)
    expect(second.delivered).toEqual(first.delivered)
    await second.press()
    expect(second.wallet.asked).toBe(0)
    expect(chain.calls.sent).toBe(1)

    const third = await visit(chain, storage, {}, {}, false)
    expect(third.delivered).toEqual(first.delivered)
    await third.showResult()
    expect(first.record.read().open).toBeUndefined()
    const after = await visit(chain, storage)
    expect(after.delivered).toEqual([])
  })

  test("after a reload follows the same purchase to its coin", async () => {
    const first = await visit()
    await first.press()
    first.leave()
    const second = await visit(first.chain, first.storage)
    expect(second.view().step).toBe("drawing")
    expect(second.record.read().open).toEqual(first.record.read().open!)
    await second.chain.settle()
    await second.tick()
    expect(second.delivered).toHaveLength(1)
    expect(second.wallet.asked).toBe(0)
  })

  const endings = {
    coin: async ({ chain }) => void (await chain.settle()),
    refund: async ({ chain }) => {
      chain.pass({ slots: 96 })
      await chain.refund()
      await chain.claim()
    },
    "refusal in the block": async ({ chain, raw }) => chain.refuseInBlock(raw!),
    "purchase that never arrived": async ({ chain }) => chain.pass({ blocks: 200 }),
  } satisfies Record<
    string,
    (purchase: { chain: ReturnType<typeof testChain>; raw?: Uint8Array }) => Promise<void>
  >
  const told = {
    coin: undefined,
    refund: "refunded",
    "refusal in the block": "refused",
    "purchase that never arrived": "expired",
  } as const satisfies Record<keyof typeof endings, unknown>
  for (const [name, finish] of Object.entries(endings))
    test(`a ${name} that was read as the buyer left is told on the next visit`, async () => {
      const first = await visit()
      const { chain } = first
      const arrives = name === "coin" || name === "refund"
      let raw: Uint8Array | undefined
      if (!arrives)
        chain.rpc.sendRawTransaction = async (bytes) => {
          raw = bytes
          throw new TypeError("Failed to fetch")
        }
      await first.press()
      const { open } = first.record.read()
      await finish({ chain, raw })
      // The buyer leaves while the page reads how it ended. The answers still arrive.
      const read = chain.rpc.getMultipleAccountsInfoAndContext
      chain.rpc.getMultipleAccountsInfoAndContext = (addresses) => {
        first.leave()
        return read(addresses)
      }
      await first.tick()
      chain.rpc.getMultipleAccountsInfoAndContext = read
      expect(first.delivered).toEqual([])
      expect(first.record.read()).toEqual({ open, results: [], refunds: [] })

      const second = await visit(chain, first.storage)
      await second.tick()
      expect(second.delivered).toHaveLength(name === "coin" ? 1 : 0)
      expect(second.view().notice?.about).toBe(told[name as keyof typeof endings])
      expect(second.record.read().open).toBeUndefined()
      expect(second.wallet.asked).toBe(0)
    })

  for (const [name, finish] of Object.entries(endings))
    test(`a ${name} is told on the next visit when the buyer leaves while its end waits to be saved`, async () => {
      const first = await visit()
      const { chain, storage } = first
      let raw: Uint8Array | undefined
      if (name !== "coin" && name !== "refund")
        chain.rpc.sendRawTransaction = async (bytes) => {
          raw = bytes
          throw new TypeError("Failed to fetch")
        }
      await first.press()
      const { open } = first.record.read()
      await finish({ chain, raw })
      const release = holdLock(storage.locks, first.record.key + ":update")
      await first.tick()
      first.leave()
      release()
      await settle()
      expect(first.delivered).toEqual([])
      // A refusal is told while the page still reads what is possible now.
      expect(first.view().notice?.about).toBe(
        name === "refusal in the block" ? "refused" : undefined,
      )
      expect(first.record.read()).toMatchObject({ open: open!, refunds: [] })

      const second = await visit(chain, storage)
      await second.tick()
      expect(second.delivered).toHaveLength(name === "coin" ? 1 : 0)
      expect(second.view().notice?.about).toBe(told[name as keyof typeof endings])
      expect(second.record.read().open).toBeUndefined()
      expect(second.wallet.asked).toBe(0)
    })

  test("a purchase refused before it was sent stays open when the buyer leaves while its end waits to be saved", async () => {
    const first = await visit()
    const { chain, storage } = first
    chain.network.send = 6009
    let release = () => {}
    const { sendRawTransaction: send } = chain.rpc
    chain.rpc.sendRawTransaction = (bytes) => {
      release = holdLock(storage.locks, first.record.key + ":update")
      return send(bytes)
    }
    await first.press()
    const { open } = first.record.read()
    first.leave()
    release()
    await settle()
    expect(first.view().notice).toBeNull()
    expect(first.record.read().open).toEqual(open!)

    chain.pass({ blocks: 200 })
    const second = await visit(chain, storage)
    expect(second.view().notice?.about).toBe("expired")
    expect(second.record.read().open).toBeUndefined()
    expect(second.wallet.asked).toBe(0)
  })

  test("a refusal is not closed when the buyer leaves before it is told", async () => {
    const first = await visit()
    const { chain } = first
    let raw: Uint8Array | undefined
    chain.rpc.sendRawTransaction = async (bytes) => {
      raw = bytes
      throw new TypeError("Failed to fetch")
    }
    await first.press()
    await chain.refuseInBlock(raw!)
    // Once it is known, the page reads the pool again to say what is possible now. The buyer leaves during that.
    const { getMultipleAccountsInfoAndContext: read } = chain.rpc
    let reads = 0
    chain.rpc.getMultipleAccountsInfoAndContext = (addresses) => {
      if (++reads === 2) first.leave()
      return read(addresses)
    }
    await first.tick()
    expect(reads).toBe(2)
    expect(first.record.read().open).toBeDefined()
    chain.rpc.getMultipleAccountsInfoAndContext = read
    const second = await visit(chain, first.storage)
    expect(second.view().notice?.about).toBe("refused")
  })

  test("a wallet switch while it signs sends nothing", async () => {
    const tab = await visit()
    tab.wallet.answer = async (bytes) => {
      tab.leave()
      return tab.chain.sign(bytes)
    }
    await tab.press()
    expect(tab.chain.calls.sent).toBe(0)
    expect(tab.record.read()).toEqual({ results: [], refunds: [] })
  })

  test("a second tab follows the purchase of the first instead of paying again", async () => {
    const first = await visit()
    const second = await visit(first.chain, first.storage)
    await first.press()
    await first.chain.set({ busy: false })
    await second.press()
    expect(second.wallet.asked).toBe(0)
    expect(first.chain.calls.sent).toBe(1)
    await second.tick()
    expect(second.view().step).toBe("drawing")
  })

  test("a second tab links to the purchase of the first even when it cannot read it", async () => {
    const first = await visit()
    const second = await visit(first.chain, first.storage, {
      // The network goes away right after this tab finds the purchase.
      async lock(_, run) {
        const outcome = await run()
        for (const name of Object.keys(first.chain.rpc))
          if (name.startsWith("get"))
            Object.assign(first.chain.rpc, {
              [name]: () => Promise.reject(new TypeError("offline")),
            })
        return outcome
      },
    })
    await first.press()
    const { signature } = first.record.read().open!
    await first.chain.set({ busy: false })
    await second.press()
    await second.tick()
    await second.tick()
    expect(second.view().notice).toMatchObject({ signature })
    expect(second.wallet.asked).toBe(0)
  })

  test("a second tab does not ask while the first one is asking", async () => {
    const tab = await visit(testChain(), memoryStorage(), { lock: async () => null })
    await tab.press()
    expect(tab.wallet.asked).toBe(0)
    expect(tab.view().step).toBe("unreadable")
  })

  test("two tabs that read the same refund at once tell it and keep it once", async () => {
    const first = await visit()
    const { chain, storage } = first
    await first.press()
    const second = await visit(chain, storage)
    await endings.refund({ chain })
    const release = holdLock(storage.locks, first.record.key + ":update")
    await first.tick()
    await second.tick()
    expect(first.record.read().refunds).toEqual([])
    release()
    await settle()
    for (const tab of [first, second]) expect(tab.view().notice?.about).toBe("refunded")
    expect(first.record.read()).toEqual({
      results: [],
      refunds: [expect.objectContaining({ paid: PRICE })],
    })
  })

  test("a purchase whose lock cannot be asked for says nothing was charged", async () => {
    const chain = testChain()
    const quote = mock((...request: Parameters<typeof chain.quote>) => chain.quote(...request))
    let denied = true
    const storage = memoryStorage()
    const tab = await visit(chain, storage, {
      quote,
      lock: (key, run) => {
        if (denied) throw new DOMException("Denied", "SecurityError")
        return storage.locks.request(key, { ifAvailable: true }, (held) => (held ? run() : null))
      },
    })
    await tab.press()
    expect(quote).not.toHaveBeenCalled()
    expect(tab.wallet.asked).toBe(0)
    expect(tab.view()).toMatchObject({
      step: "unreadable",
      notice: { title: "Can’t check now", detail: "You weren’t charged for the draw." },
    })
    expect(reported.mock.calls).toEqual([[expect.objectContaining({ name: "SecurityError" })]])
    denied = false
    await tab.check()
    await tab.press()
    expect(chain.calls.sent).toBe(1)
  })

  test.each([
    ["is held", async () => null],
    ["cannot be asked for", () => Promise.reject(new DOMException("Denied", "SecurityError"))],
  ])("a purchase whose lock %s follows the one another tab saved", async (_, lock) => {
    const first = await visit()
    const second = await visit(first.chain, first.storage, { lock })
    await first.press()
    await first.chain.set({ busy: false })
    await second.press()
    await second.tick()
    expect(second.view().step).toBe("drawing")
    expect(second.view().notice).toBeNull()
    expect(second.wallet.asked).toBe(0)
    expect(first.chain.calls.sent).toBe(1)
  })
})

describe("a preparation that never finishes", () => {
  beforeEach(() => void jest.useFakeTimers())
  afterEach(() => void jest.useRealTimers())

  const steps = ["getGenesisHash", "quote", "getAccountInfo", "getLatestBlockhash"] as const

  for (const step of steps)
    test(`at ${step} opens no wallet, neither at the deadline nor when the answer comes late`, async () => {
      const chain = testChain()
      const late = Promise.withResolvers<void>()
      let waiting = 0
      let quoted = 0
      const hold =
        <A extends unknown[], T>(run: (...args: A) => Promise<T>) =>
        async (...args: A) => {
          waiting++
          await late.promise
          return run(...args)
        }
      const tab = await visit(chain, memoryStorage(), {
        quote(request) {
          quoted++
          const issue = () => chain.quote(request)
          return step === "quote" ? hold(issue)() : issue()
        },
        // The reads before the purchase use the same calls, so hold only those of the preparation.
        lock(_, run) {
          if (step !== "quote") Object.assign(chain.rpc, { [step]: hold(chain.rpc[step] as never) })
          return run()
        },
      })
      await tab.press()
      expect(waiting).toBeGreaterThan(0)
      jest.advanceTimersByTime(PREPARE_MS - 1)
      await settle()
      expect(tab.view().step).toBe("preparing")
      jest.advanceTimersByTime(1)
      await settle()
      expect(tab.view().step).toBe("unreadable")
      late.resolve()
      await settle()
      expect(tab.view().step).toBe("unreadable")
      expect(tab.wallet.asked).toBe(0)
      expect(tab.chain.calls.sent).toBe(0)
      // Each quote counts against the buyer's limit, so none is asked for a purchase that was given up.
      expect(quoted).toBe(step === "quote" ? 1 : 0)
      expect(tab.record.read()).toEqual({ results: [], refunds: [] })
    })

  test("leaving with the last read outstanding never reserves or opens the wallet", async () => {
    const chain = testChain()
    const response =
      Promise.withResolvers<Awaited<ReturnType<typeof chain.rpc.getLatestBlockhash>>>()
    const quote = spyOn(chain, "quote")
    const blockhash = await chain.rpc.getLatestBlockhash()
    chain.rpc.getLatestBlockhash = () => response.promise
    const tab = await visit(chain, memoryStorage(), { quote })
    await tab.press()
    expect(tab.view().step).toBe("preparing")
    tab.leave()
    response.resolve(blockhash)
    await settle()
    expect(quote).not.toHaveBeenCalled()
    expect(tab.wallet.asked).toBe(0)
    expect(chain.calls.sent).toBe(0)
  })
})

describe("HTTP 429 before the wallet opens", () => {
  beforeEach(() => void jest.useFakeTimers())
  afterEach(() => void jest.useRealTimers())

  for (const [header, delay] of [
    [null, 2_000],
    ["invalid", 2_000],
    ["3", 3_000],
    [new Date(4_000).toUTCString(), 4_000],
  ] as const)
    test(`honors the retry delay for ${header}`, async () => {
      jest.setSystemTime(0)
      const chain = testChain()
      const blockhash = spyOn(chain.rpc, "getLatestBlockhash").mockRejectedValueOnce(
        new RpcRateLimit(header),
      )
      const quote = spyOn(chain, "quote")
      const tab = await visit(chain, memoryStorage(), { quote })
      await tab.press()
      await tab.press()
      jest.advanceTimersByTime(delay - 1)
      await settle()
      expect(blockhash).toHaveBeenCalledTimes(1)
      expect(quote).not.toHaveBeenCalled()
      expect(tab.wallet.asked).toBe(0)
      jest.advanceTimersByTime(1)
      await settle()
      expect(blockhash).toHaveBeenCalledTimes(2)
      expect(quote).toHaveBeenCalledTimes(1)
      expect(tab.wallet.asked).toBe(1)
      expect(chain.calls.sent).toBe(1)
    })

  for (const recovers of [true, false])
    test(`on the balance ${recovers ? "once allows one purchase" : "twice stops before the quote"}`, async () => {
      const chain = testChain()
      const quote = spyOn(chain, "quote")
      const canPay = jest.fn(async (): Promise<boolean> => {
        if (recovers && canPay.mock.calls.length > 1) return true
        throw new RpcRateLimit("1")
      })
      const tab = await visit(chain, memoryStorage(), { quote }, { canPay })
      await tab.press()
      jest.advanceTimersByTime(999)
      await settle()
      expect(canPay).toHaveBeenCalledTimes(1)
      expect(tab.view().step).toBe("preparing")
      expect(quote).not.toHaveBeenCalled()
      jest.advanceTimersByTime(1)
      await settle()
      jest.advanceTimersByTime(READ_MS)
      await settle()
      expect(canPay).toHaveBeenCalledTimes(2)
      const times = recovers ? 1 : 0
      expect(quote).toHaveBeenCalledTimes(times)
      expect(tab.wallet.asked).toBe(times)
      expect(chain.calls.sent).toBe(times)
      if (!recovers) expect(tab.view().notice?.about).toBe("unreadable")
    })

  for (const reason of ["expired", "differentAccount"] as const)
    test(`a press blocked by ${reason} during a read retry cannot reserve a quote`, async () => {
      const chain = testChain()
      const blockhash = spyOn(chain.rpc, "getLatestBlockhash").mockRejectedValueOnce(
        new RpcRateLimit("1"),
      )
      const quote = spyOn(chain, "quote")
      const tab = await visit(chain, memoryStorage(), { quote })
      let valid = true
      await tab.press(() => (valid ? null : reason))
      valid = false
      jest.advanceTimersByTime(1_000)
      await settle()
      expect(blockhash).toHaveBeenCalledTimes(2)
      expect(quote).not.toHaveBeenCalled()
      expect(tab.wallet.asked).toBe(0)
      expect(chain.calls.sent).toBe(0)
      expect(tab.view().step).toBe("ready")
      if (reason === "expired") expect(tab.view().notice?.about).toBe("unreadable")
      else expect(tab.view().notice).toBeNull()
    })

  test("checks again immediately if Retry-After does not fit", async () => {
    const chain = testChain()
    const blockhash = jest.fn(() => Promise.reject(new RpcRateLimit("20")))
    const quote = spyOn(chain, "quote")
    chain.rpc.getLatestBlockhash = blockhash
    const tab = await visit(chain, memoryStorage(), { quote })
    await tab.press()
    expect(tab.view().step).toBe("unreadable")
    jest.advanceTimersByTime(20_000)
    await settle()
    expect(blockhash).toHaveBeenCalledTimes(1)
    expect(quote).not.toHaveBeenCalled()
    expect(tab.wallet.asked).toBe(0)
    expect(chain.calls.sent).toBe(0)
  })

  test("with a hidden Retry-After, tries again when a ten-second limit has passed", async () => {
    const clock = spyOn(performance, "now").mockReturnValue(0)
    try {
      const chain = testChain()
      const blockhash = spyOn(chain.rpc, "getLatestBlockhash")
        .mockRejectedValueOnce(new RpcRateLimit(null))
        .mockRejectedValueOnce(new RpcRateLimit(null))
      const quote = spyOn(chain, "quote")
      const tab = await visit(chain, memoryStorage(), { quote })
      await tab.press()
      clock.mockReturnValue(2_000)
      jest.advanceTimersByTime(2_000)
      await settle()
      expect(blockhash).toHaveBeenCalledTimes(2)
      expect(tab.view().step).toBe("preparing")
      clock.mockReturnValue(10_499)
      jest.advanceTimersByTime(8_499)
      await settle()
      expect(blockhash).toHaveBeenCalledTimes(2)
      expect(quote).not.toHaveBeenCalled()
      clock.mockReturnValue(10_500)
      jest.advanceTimersByTime(1)
      await settle()
      expect(blockhash).toHaveBeenCalledTimes(3)
      expect(quote).toHaveBeenCalledTimes(1)
      expect(tab.wallet.asked).toBe(1)
      expect(chain.calls.sent).toBe(1)
    } finally {
      clock.mockRestore()
    }
  })

  test("leaving during Retry-After cancels the next read and the quote", async () => {
    const chain = testChain()
    const blockhash = spyOn(chain.rpc, "getLatestBlockhash").mockRejectedValueOnce(
      new RpcRateLimit("1"),
    )
    const quote = spyOn(chain, "quote")
    const tab = await visit(chain, memoryStorage(), { quote })
    await tab.press()
    expect(tab.view().step).toBe("preparing")
    tab.leave()
    jest.advanceTimersByTime(1_000)
    await settle()
    expect(blockhash).toHaveBeenCalledTimes(1)
    expect(quote).not.toHaveBeenCalled()
    expect(tab.wallet.asked).toBe(0)
    expect(chain.calls.sent).toBe(0)
  })

  test("a wallet that disconnects during a read retry cannot reserve a quote", async () => {
    const chain = testChain()
    spyOn(chain.rpc, "getLatestBlockhash").mockRejectedValueOnce(new RpcRateLimit("1"))
    const quote = spyOn(chain, "quote")
    let connected = true
    const tab = await visit(chain, memoryStorage(), { quote, canSign: async () => connected })
    await tab.press()
    connected = false
    jest.advanceTimersByTime(1_000)
    await settle()
    expect(quote).not.toHaveBeenCalled()
    expect(tab.wallet.asked).toBe(0)
    expect(chain.calls.sent).toBe(0)
  })

  test("a read that recovers after the preparation deadline cannot reserve a quote", async () => {
    const chain = testChain()
    const latest = await chain.rpc.getLatestBlockhash()
    const response = Promise.withResolvers<typeof latest>()
    const blockhash = jest.fn(() => response.promise).mockRejectedValueOnce(new RpcRateLimit("1"))
    const quote = spyOn(chain, "quote")
    chain.rpc.getLatestBlockhash = blockhash
    const tab = await visit(chain, memoryStorage(), { quote })
    await tab.press()
    jest.advanceTimersByTime(1_000)
    await settle()
    expect(blockhash).toHaveBeenCalledTimes(2)
    jest.advanceTimersByTime(PREPARE_MS - 1_000)
    await settle()
    expect(tab.view().step).toBe("unreadable")
    response.resolve(latest)
    await settle()
    expect(quote).not.toHaveBeenCalled()
    expect(tab.wallet.asked).toBe(0)
    expect(chain.calls.sent).toBe(0)
  })

  test("gets the blockhash after a stalled payment config read and uses its expiry", async () => {
    const chain = testChain()
    spyOn(chain.rpc, "getAccountInfo").mockRejectedValueOnce(new RpcRateLimit("2"))
    const tab = await visit(chain)
    const initial = await chain.rpc.getLatestBlockhash()
    await tab.press()
    chain.pass({ blocks: 151 })
    jest.advanceTimersByTime(2_000)
    await settle()
    expect(chain.calls.sent).toBe(1)
    expect(tab.record.read().open?.lastValidBlockHeight).toBe(initial.lastValidBlockHeight + 151)
  })
})

describe("an answer that never comes from the wallet", () => {
  beforeEach(() => void jest.useFakeTimers())
  afterEach(() => void jest.useRealTimers())

  test("taking back a menu press before quote expiry continues the same purchase", async () => {
    const chain = testChain()
    const menu = Promise.withResolvers<boolean>()
    const quote = mock((request: Parameters<typeof chain.quote>[0]) => chain.quote(request))
    const tab = await visit(chain, memoryStorage(), { quote })
    const outcome = tab.services.buy({
      deadline: performance.now() + PREPARE_MS,
      walletOpens() {},
      signed() {},
      submitted() {},
      canStart: ({ when }) => (when === "beforeWallet" ? menu.promise : true),
      hideWalletUI: () => true,
    })
    await settle()
    expect(quote).toHaveBeenCalledTimes(1)
    expect(tab.wallet.asked).toBe(0)
    jest.advanceTimersByTime(40_000)
    menu.resolve(true)
    expect(await outcome).toBe("sent")
    expect(quote).toHaveBeenCalledTimes(1)
    expect(tab.wallet.asked).toBe(1)
    expect(chain.calls.sent).toBe(1)
  })

  test("a menu page that never arrives ends preparation at quote expiry and another tab can draw", async () => {
    const chain = testChain()
    const storage = memoryStorage()
    const menu = Promise.withResolvers<boolean>()
    let waiting = false
    const quote = mock((request: Parameters<typeof chain.quote>[0]) =>
      chain.quote(request, { left: 5 }),
    )
    let buy: PurchaseServices<SavedPurchase>["buy"]
    const tab = await visit(
      chain,
      storage,
      { quote },
      {
        buy: (progress) =>
          buy({
            ...progress,
            canStart: ({ when }) => {
              if (when !== "beforeWallet") return true
              waiting = true
              return menu.promise
            },
          }),
      },
    )
    buy = tab.services.buy
    const second = await visit(chain, storage)
    try {
      await tab.press()
      expect(waiting).toBe(true)
      expect(tab.view().step).toBe("preparing")
      jest.advanceTimersByTime(4_999)
      await settle()
      expect(tab.view().step).toBe("preparing")
      jest.advanceTimersByTime(1)
      await settle()
      expect(tab.view().notice?.title).toBe("Can’t check now")
      expect(tab.wallet.asked).toBe(0)
      await second.press()
      expect(second.wallet.asked).toBe(1)
      expect(chain.calls.sent).toBe(1)
      menu.resolve(true)
      await settle()
      expect(tab.wallet.asked).toBe(0)
    } finally {
      menu.resolve(false)
    }
  })

  for (const [menuMs, walletMs] of [
    [75_000, 0],
    [30_000, 21_000],
  ] as const)
    test(`a draw after a ${menuMs}ms menu wait can be retried if the chain moves on`, async () => {
      const chain = testChain()
      chain.connection.getBlockHeight = async () => (await chain.rpc.getEpochInfo()).blockHeight
      const menu = Promise.withResolvers<boolean>()
      const approval = Promise.withResolvers<void>()
      let buy: PurchaseServices<SavedPurchase>["buy"]
      const tab = await visit(
        chain,
        memoryStorage(),
        {},
        {
          buy: (progress) =>
            buy({
              ...progress,
              canStart: (wait) =>
                wait.when === "beforeWallet" ? menu.promise : progress.canStart(wait),
            }),
        },
      )
      buy = tab.services.buy
      const sign = tab.wallet.answer
      tab.wallet.answer = async (bytes) => {
        if (walletMs) await approval.promise
        return sign(bytes)
      }
      await tab.press()
      jest.advanceTimersByTime(menuMs)
      if (!walletMs) chain.pass({ blocks: 151 })
      menu.resolve(true)
      await settle()
      if (walletMs) {
        expect(tab.wallet.asked).toBe(1)
        chain.pass({ blocks: 151 })
        jest.advanceTimersByTime(walletMs)
      }
      approval.resolve()
      await settle()
      expect(tab.wallet.asked).toBe(Number(walletMs !== 0))
      expect(chain.calls.sent).toBe(0)
      expect(tab.view().notice?.detail).toBe("The purchase didn’t go through. You can draw again.")
    })

  test("a connection problem keeps its reconnect notice while a menu is on its way", async () => {
    const chain = testChain()
    const menu = Promise.withResolvers<boolean>()
    let buy: PurchaseServices<SavedPurchase>["buy"]
    const tab = await visit(
      chain,
      memoryStorage(),
      { canSign: async () => false },
      {
        buy: (progress) => buy({ ...progress, canStart: () => menu.promise }),
      },
    )
    buy = tab.services.buy
    await tab.press()
    jest.advanceTimersByTime(PREPARE_MS + 1)
    await settle()
    menu.resolve(true)
    await settle()
    expect(tab.connectionFailures).toEqual(["unavailable"])
    expect(tab.wallet.asked).toBe(0)
  })

  test("a slow quote lets the buyer try the draw again", async () => {
    const chain = testChain()
    const response = Promise.withResolvers<void>()
    const quote = mock(async (request: Parameters<typeof chain.quote>[0]) => {
      const paid = await chain.quote(request)
      await response.promise
      return paid
    })
    const tab = await visit(chain, memoryStorage(), { quote })
    const expiresAt = Date.now() + 1_000
    await tab.press((quoted) => (quoted || Date.now() < expiresAt ? null : "expired"))
    expect(quote).toHaveBeenCalledTimes(1)
    jest.advanceTimersByTime(2_000)
    response.resolve()
    await settle()
    expect(tab.wallet.asked).toBe(0)
    expect(chain.calls.sent).toBe(0)
    expect(tab.view().notice?.title).toBe("Can’t check now")
  })

  test("reconnecting comes before the quote and the full signature window", async () => {
    const chain = testChain()
    chain.connection.getBlockHeight = async () =>
      (await chain.rpc.getLatestBlockhash()).lastValidBlockHeight
    const connection = Promise.withResolvers<"connected">()
    const quote = mock((request: Parameters<typeof chain.quote>[0]) => chain.quote(request))
    const tab = await visit(
      chain,
      memoryStorage(),
      { quote },
      {
        connectWallet(walletOpens) {
          walletOpens()
          return connection.promise
        },
      },
    )
    const approval = Promise.withResolvers<void>()
    const sign = tab.wallet.answer
    tab.wallet.answer = async (bytes) => {
      await approval.promise
      return sign(bytes)
    }
    await tab.press()
    jest.advanceTimersByTime(100_000)
    await tab.press()
    expect(quote).not.toHaveBeenCalled()
    expect(tab.wallet.asked).toBe(0)
    connection.resolve("connected")
    await settle()
    expect(quote).toHaveBeenCalledTimes(1)
    expect(tab.wallet.asked).toBe(1)
    jest.advanceTimersByTime(89_000)
    approval.resolve()
    await settle()
    expect(tab.record.read().open).toBeDefined()
    expect(chain.calls.sent).toBe(1)
  })

  test("a quote response arriving three seconds late does not extend approval", async () => {
    const chain = testChain()
    chain.connection.getBlockHeight = async () =>
      (await chain.rpc.getLatestBlockhash()).lastValidBlockHeight
    const response = Promise.withResolvers<void>()
    const approval = Promise.withResolvers<void>()
    const quote = mock(async (request: Parameters<typeof chain.quote>[0]) => {
      const answer = await chain.quote(request)
      await response.promise
      return answer
    })
    const tab = await visit(chain, memoryStorage(), { quote })
    const sign = tab.wallet.answer
    tab.wallet.answer = async (bytes) => {
      await approval.promise
      return sign(bytes)
    }
    await tab.press()
    expect(quote).toHaveBeenCalledTimes(1)
    expect(tab.wallet.asked).toBe(0)
    jest.advanceTimersByTime(3_000)
    response.resolve()
    await settle()
    expect(tab.wallet.asked).toBe(1)

    jest.advanceTimersByTime(88_000)
    approval.resolve()
    await settle()
    expect(tab.view().notice?.about).toBe("signatureTimeout")
    expect(tab.record.read().open).toBeUndefined()
    expect(chain.calls.sent).toBe(0)
  })

  test("disconnecting during the block height check prevents saving and sending", async () => {
    const chain = testChain()
    const height = Promise.withResolvers<number>()
    const approval = Promise.withResolvers<void>()
    const read = mock(() => height.promise)
    chain.connection.getBlockHeight = read
    let connected = true
    const tab = await visit(chain, memoryStorage(), { canSign: async () => connected })
    const sign = tab.wallet.answer
    tab.wallet.answer = async (bytes) => {
      await approval.promise
      return sign(bytes)
    }
    const saves = spyOn(tab.record, "open")
    await tab.press()
    jest.advanceTimersByTime(46_000)
    approval.resolve()
    await settle()
    expect(read).toHaveBeenCalledTimes(1)
    connected = false
    height.resolve((await chain.rpc.getLatestBlockhash()).lastValidBlockHeight)
    await settle()
    expect(saves).not.toHaveBeenCalled()
    expect(chain.calls.sent).toBe(0)
  })

  test("a still valid blockhash cannot revive a quote that expired during the height check", async () => {
    const chain = testChain()
    const height = Promise.withResolvers<number>()
    const release = Promise.withResolvers<void>()
    const read = mock(() => height.promise)
    chain.connection.getBlockHeight = read
    const tab = await visit(chain)
    const sign = tab.wallet.answer
    tab.wallet.answer = async (bytes) => {
      await release.promise
      return sign(bytes)
    }
    await tab.press()
    jest.advanceTimersByTime(89_000)
    release.resolve()
    await settle()
    expect(read).toHaveBeenCalledTimes(1)
    jest.advanceTimersByTime(1_001)
    height.resolve((await chain.rpc.getLatestBlockhash()).lastValidBlockHeight)
    await settle()
    expect(tab.record.read().open).toBeUndefined()
    expect(chain.calls.sent).toBe(0)
    expect(tab.view().notice?.detail).toBe("The purchase didn’t go through. You can draw again.")
  })
  for (const [wall, expired] of [
    [46_000, true],
    [91_000, true],
    [-46_000, false],
  ] as const)
    test(`wallet approval after a wall clock shift of ${wall}ms ${expired ? "does not" : "can"} send`, async () => {
      const chain = testChain()
      const height = mock(
        async () => (await chain.rpc.getLatestBlockhash()).lastValidBlockHeight + 1,
      )
      chain.connection.getBlockHeight = height
      const tab = await visit(chain)
      const release = Promise.withResolvers<void>()
      const sign = tab.wallet.answer
      tab.wallet.answer = async (bytes) => {
        await release.promise
        return sign(bytes)
      }
      await tab.press()
      jest.setSystemTime(Date.now() + wall)
      release.resolve()
      await settle()
      expect(height).toHaveBeenCalledTimes(Number(wall === 46_000))
      expect(chain.calls.sent).toBe(Number(!expired))
      if (expired) expect(tab.view().notice?.about).toBe("signatureTimeout")
    })

  for (const [seconds, height, expected, reads] of [
    [44, "expired", "sent", 0],
    [46, "last", "sent", 1],
    [46, "expired", "expired", 1],
    [46, "unreadable", "sent", 1],
    [89.999, "last", "sent", 1],
    [90.001, "last", "timeout", 0],
  ] as const)
    test(`an approval at ${seconds}s with block height ${height} is ${expected}`, async () => {
      const chain = testChain()
      const { lastValidBlockHeight } = await chain.rpc.getLatestBlockhash()
      const read = mock(async () => {
        if (height === "unreadable") throw new TypeError("Failed to fetch")
        return lastValidBlockHeight + Number(height === "expired")
      })
      chain.connection.getBlockHeight = read
      const tab = await visit(chain)
      const release = Promise.withResolvers<void>()
      const sign = tab.wallet.answer
      tab.wallet.answer = async (bytes) => {
        await release.promise
        return sign(bytes)
      }
      const saves = spyOn(tab.record, "open")
      await tab.press()
      jest.advanceTimersByTime(seconds * 1000)
      release.resolve()
      await settle()
      expect(read).toHaveBeenCalledTimes(reads)
      expect(saves).toHaveBeenCalledTimes(Number(expected === "sent"))
      expect(chain.calls.sent).toBe(Number(expected === "sent"))
      if (expected === "expired")
        expect(tab.view()).toMatchObject({
          step: "ready",
          notice: {
            kind: "info",
            title: "You weren’t charged for the draw",
            detail: "The purchase didn’t go through. You can draw again.",
            stays: true,
          },
        })
      if (expected === "timeout") expect(tab.view().notice?.about).toBe("signatureTimeout")
    })

  test("gives the wallet time, then a late approval cannot buy or interfere with a retry", async () => {
    const tab = await visit()
    const first = Promise.withResolvers<WalletSignature>()
    const sign = tab.wallet.answer
    let bytes: Uint8Array | undefined
    tab.wallet.answer = (unsigned) => {
      bytes = unsigned
      return first.promise
    }
    await tab.press()
    jest.advanceTimersByTime(80_000)
    await settle()
    expect(tab.view().step).toBe("wallet")
    jest.advanceTimersByTime(10_000)
    await settle()
    expect(tab.view()).toMatchObject({
      step: "ready",
      notice: { about: "signatureTimeout", stays: true },
    })
    expect(tab.record.read().open).toBeUndefined()
    expect(tab.chain.calls.sent).toBe(0)

    tab.wallet.answer = sign
    await tab.press()
    const retry = tab.record.read().open
    expect(retry).toBeDefined()
    first.resolve(await sign(bytes!))
    await settle()
    expect(tab.record.read().open).toEqual(retry)
    expect(tab.wallet.asked).toBe(2)
    expect(tab.chain.calls.sent).toBe(1)
  })
})

describe("an answer that never comes after the signature", () => {
  beforeEach(() => void jest.useFakeTimers())
  afterEach(() => void jest.useRealTimers())

  test("to the sending ends the wait, with the link, and the purchase is followed", async () => {
    const tab = await visit()
    const { chain } = tab
    const { sendRawTransaction: send, getMultipleAccountsInfoAndContext: read } = chain.rpc
    const late = Promise.withResolvers<never>()
    chain.rpc.sendRawTransaction = async (raw) => {
      await send(raw)
      return late.promise
    }
    await tab.press()
    const { open } = tab.record.read()
    chain.rpc.getMultipleAccountsInfoAndContext = () => Promise.reject(new TypeError("offline"))
    jest.advanceTimersByTime(SEND_MS - 1)
    await settle()
    expect(tab.view()).toMatchObject({ step: "confirming", notice: null })
    jest.advanceTimersByTime(1)
    await settle()
    expect(tab.view()).toMatchObject({
      step: "resultUnknown",
      notice: { about: "unread", signature: open!.signature },
    })
    // A refusal that comes late no longer counts: only the chain says how it ended.
    late.reject(
      new SendTransactionError({ action: "simulate", signature: "", transactionMessage: "failed" }),
    )
    await settle()
    expect(tab.record.read().open).toEqual(open!)
    chain.rpc.getMultipleAccountsInfoAndContext = read
    await tab.tick()
    expect(tab.view().step).toBe("drawing")
    expect(tab.wallet.asked).toBe(1)
    expect(chain.calls.sent).toBe(1)
  })

  test("to a read of the result leaves the purchase to the next read, even when it comes late", async () => {
    const tab = await visit()
    const { chain } = tab
    await tab.press()
    const { signature: settlement } = await chain.settle()
    const read = chain.rpc.getTransaction.bind(chain.rpc)
    const late = Promise.withResolvers<void>()
    // The last request of the read, so its answer completes it.
    chain.rpc.getTransaction = async (signature) => {
      if (signature === settlement) await late.promise
      return read(signature)
    }
    await tab.tick()
    const { open } = tab.record.read()
    expect(open).toBeDefined()
    jest.advanceTimersByTime(PURCHASE_READ_MS)
    await settle()
    // The next read fails, then the first one finds the coin. Nobody would see it, so the purchase stays open.
    chain.rpc.getTransaction = () => Promise.reject(new TypeError("offline"))
    await tab.tick()
    late.resolve()
    await settle()
    expect(tab.record.read()).toEqual({ open: open!, results: [], refunds: [] })
    expect(tab.delivered).toEqual([])
    chain.rpc.getTransaction = read
    await tab.tick()
    expect(tab.delivered).toHaveLength(1)
    expect(tab.record.read().results).toHaveLength(1)
    expect(tab.record.read().open).toBeUndefined()
  })
})

describe("what the chain says is checked", () => {
  test("a result from the slot of the purchase is not shown as a coin", async () => {
    const tab = await visit()
    await tab.press()
    await tab.chain.settle({ after: 0 })
    await tab.tick()
    await tab.tick()
    expect(tab.delivered).toEqual([])
    expect(tab.view().step).toBe("resultUnknown")
    expect(reported).toHaveBeenCalled()
  })
})

test("a ticket that differs from the signed purchase is not followed", async () => {
  const first = await visit()
  await first.press()
  first.leave()
  const open = first.record.read().open!
  for (const change of [{ paid: PRICE + 1 }, { requestId: "0".repeat(32) }]) {
    await first.record.open({ ...open, ...change })
    const second = await visit(first.chain, first.storage)
    await second.tick()
    expect(second.view().step).toBe("resultUnknown")
  }
})

test("the site and the index follow the program of the SDK's IDL", () => {
  expect(clusters.devnet.programId).toBe(idl.address)
  expect(clusters.devnet.genesisHash).toBe(GENESIS)
  expect(v3Config({}).programId).toBe(idl.address)
})

test("the purchase screens and the index read the same transaction versions", () => {
  expect(MAX_TRANSACTION_VERSION).toBe(maxTransactionVersion)
})

test("the deployed index reads the program of the IDL into the database made for it", async () => {
  // The three change together. An old program ID here would fill the new database with the old coins.
  const config = await import("../wrangler.jsonc")
  const { V3_PROGRAM_ID } = config.vars
  const [index] = config.d1_databases
  expect({
    program: V3_PROGRAM_ID,
    database: index!.database_name,
    id: index!.database_id,
  }).toEqual({
    program: idl.address,
    database: "luster-testnet-draw-index",
    id: "d19cc6e4-f22a-43aa-afae-f7a09ee59ecc",
  })
  expect(idl.address).toBe("GgRzFpvF1PGi93duTHQewroTukCY7NhBQR6ruo92NCy6")
})

const earlierCoin: SavedPurchase = {
  serial: 4,
  poolBefore: 100,
  buyer: "",
  ticket: "earlier coin",
  blockValue: "value",
  slot: 5,
  at: 1,
  signature: "settled",
}

describe("the saved record", () => {
  test("a tab that waits for its signature leaves another tab free to save a result and a refund", async () => {
    const chain = testChain()
    const storage = memoryStorage()
    const tab = await visit(chain, storage)
    const asked = Promise.withResolvers<void>()
    const signature = Promise.withResolvers<Uint8Array>()
    tab.wallet.answer = (bytes) => {
      asked.resolve()
      return signature.promise.then(() => chain.sign(bytes))
    }
    await tab.press()
    await asked.promise
    const other = purchaseRecord(
      storage,
      { program: gachaProgram.toBase58(), buyer: chain.buyer.toBase58() },
      storage.alone,
    )
    const coin = { ...earlierCoin, buyer: chain.buyer.toBase58() }
    const refund = { ticket: "earlier refund", paid: PRICE, at: 1, signature: "refund" }
    await other.deliver(coin.ticket, coin)
    await other.close(refund.ticket, { refunded: refund })
    expect(tab.record.read()).toEqual({ results: [coin], refunds: [refund] })
    expect(chain.calls.sent).toBe(0)

    signature.resolve(new Uint8Array())
    await settle()
    expect(chain.calls.sent).toBe(1)
    expect(tab.record.read()).toMatchObject({ open: {}, results: [coin], refunds: [refund] })
  })

  test("asks for no quote and no signature while the record cannot be updated", async () => {
    const storage = memoryStorage()
    const chain = testChain()
    let stuck = true
    let quotes = 0
    const tab = await visit(
      chain,
      {
        ...storage,
        alone: (name, update) =>
          stuck
            ? Promise.reject(new DOMException("Too long", "TimeoutError"))
            : storage.alone(name, update),
      },
      {
        quote(request) {
          quotes++
          return chain.quote(request)
        },
      },
    )
    await tab.press()
    expect(quotes).toBe(0)
    expect(tab.wallet.asked).toBe(0)
    expect(tab.view()).toMatchObject({
      step: "unreadable",
      notice: { title: "Can’t check now", detail: "You weren’t charged for the draw." },
    })
    expect(reported.mock.calls).toEqual([[expect.objectContaining({ name: "TimeoutError" })]])
    stuck = false
    await tab.check()
    await tab.press()
    expect(tab.wallet.asked).toBe(1)
    expect(chain.calls.sent).toBe(1)
  })

  for (const change of ["the buyer changes", "the press ends"] as const)
    test(`asks for no quote and no signature when ${change} while the press waits for the record`, async () => {
      const chain = testChain()
      const quote = mock((...request: Parameters<typeof chain.quote>) => chain.quote(...request))
      const tab = await visit(chain, memoryStorage(), { quote })
      const release = holdLock(tab.storage.locks, tab.record.key + ":update")
      let ended = false
      await tab.press(() => (ended ? "expired" : null))
      expect(tab.view().step).toBe("preparing")
      if (change === "the buyer changes") tab.leave()
      else ended = true
      release()
      await settle()
      expect(quote).not.toHaveBeenCalled()
      expect(tab.wallet.asked).toBe(0)
      expect(tab.record.read()).toEqual({ results: [], refunds: [] })
    })

  test("is not sent when the update lock is lost after the signature, and says nothing was charged", async () => {
    const storage = memoryStorage()
    let stuck = false
    const tab = await visit(testChain(), {
      ...storage,
      alone: (name, update) =>
        stuck
          ? Promise.reject(new DOMException("Too long", "TimeoutError"))
          : storage.alone(name, update),
    })
    tab.wallet.answer = async (bytes) => {
      stuck = true
      return tab.chain.sign(bytes)
    }
    await tab.press()
    expect(tab.wallet.asked).toBe(1)
    expect(tab.chain.calls.sent).toBe(0)
    expect(tab.record.read().open).toBeUndefined()
    expect(tab.view()).toMatchObject({
      step: "unreadable",
      notice: { title: "Can’t check now", detail: "You weren’t charged for the draw." },
    })
    expect(reported.mock.calls).toEqual([[expect.objectContaining({ name: "TimeoutError" })]])
  })

  for (const change of ["the buyer changes", "its quote ends"] as const)
    test(`is neither sent nor shown to another tab when ${change} while it waits to be saved`, async () => {
      const storage = memoryStorage()
      const writes = spyOn(storage, "setItem")
      const tab = await visit(testChain(), storage)
      let release = () => {}
      tab.wallet.answer = async (bytes) => {
        release = holdLock(storage.locks, tab.record.key + ":update")
        return tab.chain.sign(bytes)
      }
      await tab.press()
      expect(tab.wallet.asked).toBe(1)
      expect(writes).not.toHaveBeenCalled()
      const clock = spyOn(Date, "now")
      try {
        if (change === "the buyer changes") tab.leave()
        else clock.mockReturnValue(Date.now() + 91_000)
        release()
        await settle()
      } finally {
        clock.mockRestore()
      }
      expect(writes).not.toHaveBeenCalled()
      expect(tab.chain.calls.sent).toBe(0)
      if (change === "its quote ends") expect(tab.view().notice?.about).toBe("signatureTimeout")
    })

  test("two presses while a shown result is being saved start one purchase", async () => {
    const storage = memoryStorage()
    let wait: Promise<void> | undefined
    const tab = await visit(
      testChain(),
      { ...storage, alone: async (name, run) => (await wait, storage.alone(name, run)) },
      {},
      {},
      false,
    )
    await tab.press()
    await tab.chain.settle()
    await tab.tick()
    const waiting = Promise.withResolvers<void>()
    wait = waiting.promise
    await tab.showResult()
    await tab.press()
    await tab.press()
    expect(tab.wallet.asked).toBe(1)
    waiting.resolve()
    await settle()
    expect(tab.wallet.asked).toBe(2)
    expect(tab.chain.calls.sent).toBe(2)
    expect(tab.record.read().results).toEqual(tab.delivered)
    expect(tab.record.read().open?.ticket).not.toBe(tab.delivered[0]!.ticket)
  })

  test("keeps the mismatch warning in Pulls when only the shown result fits in storage", async () => {
    const storage = memoryStorage()
    const tab = await visit(testChain(), storage, {}, {}, false)
    const write = storage.setItem.bind(storage)
    storage.setItem = (key, value) => {
      if (value.length > 600) throw new DOMException("Full", "QuotaExceededError")
      write(key, value)
    }
    await tab.press()
    const open = tab.record.read().open!
    await tab.chain.settle()
    await tab.tick()
    expect(tab.record.read()).toEqual({ open, results: [], refunds: [] })
    expect(reported).toHaveBeenCalledWith(expect.objectContaining({ name: "QuotaExceededError" }))

    const slotHash = Buffer.alloc(32, 9)
    const result = tab.delivered[0]!
    const check = await checkSavedBlockValue(result, tab.record, {
      active: () => true,
      read: async () => ({
        status: "mismatch",
        sources: ["solana", "onfinality"].map((name) => ({
          name,
          status: "found",
          contextSlot: result.slot,
          slotHash: slotHash.toString("hex"),
        })),
      }),
    })
    expect(check).toEqual({ kind: "mismatched", value: bs58.encode(slotHash) })
    expect(tab.record.read().results).toEqual([])

    await tab.showResult()
    const pulls = purchaseRecord(storage, { program: gachaProgram.toBase58(), buyer: result.buyer })
    expect(pulls.read().open).toBeUndefined()
    expect(pulls.read().results).toMatchObject([
      { buyer: result.buyer, ticket: result.ticket, check },
    ])
  })

  test("saves a confirmed purchase once the browser accepts it again, and reports the refusal once", async () => {
    const storage = memoryStorage()
    const tab = await visit(testChain(), storage)
    const write = storage.setItem.bind(storage)
    storage.setItem = (key, value) => {
      if (value.includes('"confirmed":true')) throw new DOMException("Full", "QuotaExceededError")
      write(key, value)
    }
    await tab.press()
    await tab.tick()
    expect(tab.view().step).toBe("drawing")
    expect(tab.record.read().open?.confirmed).toBeUndefined()
    expect(reported).toHaveBeenCalledTimes(1)
    storage.setItem = write
    await tab.tick()
    expect(tab.view().step).toBe("drawing")
    expect(tab.record.read().open?.confirmed).toBe(true)
    expect(reported).toHaveBeenCalledTimes(1)
  })

  for (const newOpen of [false, true]) {
    test(`saves a delivered coin after its open record ${newOpen ? "was replaced" : "disappeared"}`, async () => {
      const tab = await visit(testChain(), memoryStorage(), {}, {}, false)
      await tab.press()
      const open = tab.record.read().open!
      const replacement = { ...open, ticket: Keypair.generate().publicKey.toBase58() }
      if (newOpen) await tab.record.open(replacement)
      else await tab.record.close(open.ticket)
      await tab.chain.settle()
      await tab.tick()
      expect(tab.delivered).toHaveLength(1)
      expect(tab.record.read().results).toEqual(tab.delivered)
      await tab.showResult()
      expect(tab.record.read().open).toEqual(newOpen ? replacement : undefined)
      expect(tab.record.read().results).toEqual(tab.delivered)
    })
  }

  test("retries saving a shown result on the next press and asks for one new signature at capacity", async () => {
    const storage = memoryStorage()
    const tab = await visit(testChain(), storage, {}, {}, false)
    await tab.press()
    const open = tab.record.read().open!
    // Both purchases fit even when their encoded addresses or signatures have different lengths.
    const capacity = JSON.stringify({
      ...tab.record.read(),
      open: { ...open, ticket: "2".repeat(44), signature: "2".repeat(88) },
    }).length
    const write = storage.setItem.bind(storage)
    storage.setItem = (key, value) => {
      if (value.length > capacity) throw new DOMException("Full", "QuotaExceededError")
      write(key, value)
    }
    await tab.chain.settle()
    await tab.tick()
    expect(tab.delivered).toHaveLength(1)
    expect(tab.record.read().open).toEqual(open)
    await tab.press()
    expect(tab.delivered).toEqual([tab.delivered[0]!, tab.delivered[0]!])
    expect(tab.wallet.asked).toBe(1)
    expect(tab.record.read().open).toEqual(open)
    await tab.showResult()
    expect(tab.record.read().open).toEqual(open)
    expect(tab.wallet.asked).toBe(1)
    reported.mockClear()
    const sends = tab.chain.calls.sent
    await tab.press()
    expect(tab.delivered).toHaveLength(2)
    expect(tab.wallet.asked).toBe(2)
    expect(tab.chain.calls.sent - sends).toBe(1)
    expect(tab.record.read().open).toBeDefined()
    expect(tab.record.read().open?.ticket).not.toBe(open.ticket)
    expect(reported).toHaveBeenCalledWith(expect.objectContaining({ name: "QuotaExceededError" }))
  })

  for (const unsuccessfulWrites of [1, 2])
    test(`keeps the delivered coin when ${unsuccessfulWrites} storage writes fail`, async () => {
      const chain = testChain()
      const storage = memoryStorage()
      const first = await visit(chain, storage, {}, {}, false)
      await first.press()
      const open = first.record.read().open!
      const write = storage.setItem.bind(storage)
      let failed = 0
      storage.setItem = (key, value) => {
        if (failed++ < unsuccessfulWrites) throw new DOMException("Full", "QuotaExceededError")
        write(key, value)
      }
      await chain.settle()
      await first.tick()
      expect(first.delivered).toHaveLength(1)
      expect(first.record.read()).toEqual({ open, results: [], refunds: [] })
      await first.showResult()

      if (unsuccessfulWrites === 1)
        expect(first.record.read()).toEqual({ results: first.delivered, refunds: [] })
      else {
        expect(first.record.read()).toEqual({ open, results: [], refunds: [] })
        first.leave()
        const next = await visit(chain, storage)
        const { serial, signature, ticket } = first.delivered[0]!
        expect(next.delivered).toMatchObject([{ serial, signature, ticket }])
        expect(next.record.read()).toEqual({ results: next.delivered, refunds: [] })
      }
      expect(chain.calls.sent).toBe(1)
    })

  test("resumes an older pending record and keeps its result readable after rollback", async () => {
    const first = await visit()
    await first.press()
    const open = first.record.read().open!
    const key = ["luster-draw", gachaProgram.toBase58(), first.chain.buyer.toBase58()].join(":")
    const refund = {
      ticket: Keypair.generate().publicKey.toBase58(),
      paid: PRICE,
      at: 1,
      signature: "refund",
    }
    const earlier = { open, results: [], refunds: [refund] }
    // The release before unseen results stored these fields together in one entry.
    const storage = memoryStorage()
    storage.setItem(key, JSON.stringify(earlier))
    first.leave()

    const next = await visit(first.chain, storage, {}, {}, false)
    expect(next.record.key).toBe(key)
    expect(next.record.read()).toEqual(earlier)
    await first.chain.settle()
    await next.tick()
    expect(next.delivered).toHaveLength(1)
    const [coin] = next.delivered
    expect(JSON.parse(storage.getItem(key)!)).toEqual({ open, results: [coin], refunds: [refund] })
    await next.showResult()
    expect(JSON.parse(storage.getItem(key)!)).toEqual({ results: [coin], refunds: [refund] })
    expect(first.chain.calls.sent).toBe(1)
  })

  test("keeps one refund per ticket, for the wallet that paid", async () => {
    const storage = memoryStorage()
    const of = (buyer: string) =>
      purchaseRecord(storage, { program: "program", buyer }, storage.alone)
    const refunded = { ticket: "ticket", paid: 5, at: 1, signature: "refund" }
    await of("buyer").close("ticket", { refunded })
    await of("buyer").close("ticket", { refunded: { ...refunded, at: 2 } })
    expect(of("buyer").read()).toEqual({ results: [], refunds: [{ ...refunded, at: 2 }] })
    expect(of("other").read().refunds).toEqual([])
  })

  test("cannot be mistaken for a free draw's, and survives next to one", async () => {
    const storage = memoryStorage()
    const old = "luster-v3:pool:" + testChain().buyer.toBase58()
    storage.setItem(old, '{"draws":[1]}')
    const tab = await visit(testChain(), storage)
    await tab.press()
    expect(tab.record.key.startsWith("luster-v3:")).toBe(false)
    expect(storage.getItem(old)).toBe('{"draws":[1]}')
  })

  test("reads as empty when it is damaged", async () => {
    const tab = await visit()
    for (const saved of ["{", "null", '{"open":{"ticket":"x"},"results":3}']) {
      tab.storage.setItem(tab.record.key, saved)
      expect(tab.record.read()).toEqual({ results: [], refunds: [] })
    }
  })
})

describe("the network cost", () => {
  test("counts the accounts of the program's own IDL", () => {
    const { coder } = new Program(idl, { connection: new Connection("http://127.0.0.1:1") })
    const sizeOf = (name: string) => coder.accounts.size(name)
    expect(purchaseAccounts).toEqual({ ticket: sizeOf("ticket"), record: sizeOf("ecvrfRecord") })
  })

  test("includes rent, signature fees and the bounded priority fee, and stops if rent is unknown", async () => {
    const perByte = 2_575
    const rent = (size: number) => (size + 128) * perByte
    const fetching = spyOn(globalThis, "fetch").mockImplementation((async (
      _: unknown,
      init: { body: string },
    ) => Response.json({ result: rent(JSON.parse(init.body).params[0]) })) as never)
    const { ticket, record } = purchaseAccounts
    expect(await readNetworkCost("https://rpc.test")).toEqual({
      cost: rent(ticket) + rent(record) + 10_002,
      reserve: rent(0),
    })
    for (const reply of [{ error: { code: 429 } }, { result: 0 }, { result: "1" }]) {
      fetching.mockResolvedValueOnce(Response.json(reply))
      expect(await readNetworkCost("https://rpc.test").catch(() => null)).toBeNull()
    }
    fetching.mockRestore()
  })
})

describe("the balance one draw needs", () => {
  const costs = { cost: 2_950_652, reserve: 329_600 }
  test("covers the price, the cost and what the wallet must keep, rounded up to two digits", () => {
    expect(PRICE + costs.cost + costs.reserve).toBe(3_400_252)
    expect(balanceForDraw(PRICE, costs)).toBe(3_500_000)
    for (const cost of [1, 990_000, 1_000_000, 9_990_001, 12_345_678]) {
      const needed = balanceForDraw(PRICE, { ...costs, cost })
      expect(needed).toBeGreaterThanOrEqual(PRICE + cost + costs.reserve)
      expect(String(needed).replace(/0+$/, "").length).toBeLessThanOrEqual(2)
    }
  })

  test("follows the price and the rent instead of a fixed amount", () => {
    expect(balanceForDraw(PRICE * 100, costs)).toBeGreaterThan(balanceForDraw(PRICE, costs))
    expect(balanceForDraw(PRICE, { ...costs, cost: costs.cost * 2 })).toBeGreaterThan(
      balanceForDraw(PRICE, costs),
    )
  })

  test("rounds up when the fee takes a draw over an exact amount", () => {
    expect(balanceForDraw(PRICE, { cost: 3_050_402, reserve: 329_600 })).toBe(3_600_000)
  })
})

describe("the block value", () => {
  const hash = (byte: number) => Buffer.alloc(32, byte).toString("hex")
  const saved = bs58.encode(Buffer.from(hash(1), "hex"))
  const source = (name: string, slotHash: string | null): EcvrfSlotHashRead =>
    slotHash === null
      ? { name, contextSlot: 9, status: "missing" }
      : { name, contextSlot: 9, status: "found", slotHash }
  const both = (slotHash: string | null) => [source("a", slotHash), source("b", slotHash)]
  const says = (
    status: Exclude<EcvrfSlotHashCheck["status"], "found">,
    sources: EcvrfSlotHashRead[] = status === "expired"
      ? ["a", "b"].map((name) => ({ name, contextSlot: 9, status }))
      : both(hash(2)),
  ) => ({
    status,
    sources,
  })
  const found: EcvrfSlotHashCheck = { status: "found", slotHash: hash(1), sources: both(hash(1)) }

  for (const check of [
    { kind: "matched" },
    { kind: "mismatched", value: null },
    undefined,
  ] as const)
    test(`uses ${check?.kind ?? "no saved"} block proof when resuming the same ticket`, async () => {
      const { checkSavedBlockValue } = await import("../src/gacha/block-value")
      const storage = memoryStorage()
      const record = purchaseRecord(storage, { program: "program", buyer: "buyer" }, storage.alone)
      const result = {
        serial: 10,
        poolBefore: 100,
        buyer: "buyer",
        ticket: "ticket",
        blockValue: saved,
        slot: 1,
        at: 0,
        signature: "signature",
      }
      await record.deliver(result.ticket, { ...result, check })
      const read = mock(async () => says("expired"))
      const write = spyOn(record, "check")
      const answer = check ?? { kind: "unchecked" }
      expect(await checkSavedBlockValue(result, record, { read, active: () => true })).toEqual(
        answer,
      )
      await settle()
      expect(record.read().results[0]?.check).toEqual(answer)
      expect(read).toHaveBeenCalledTimes(check ? 0 : 1)
      expect(write).toHaveBeenCalledTimes(check ? 0 : 1)
    })
  test("is told before it is saved, and a failed save is only reported", async () => {
    const storage = memoryStorage()
    const of = { program: "program", buyer: "buyer" }
    const record = purchaseRecord(storage, of, storage.alone)
    const coin = { ...earlierCoin, buyer: "buyer", blockValue: saved }
    await record.deliver(coin.ticket, coin)
    const options = { read: async () => found, active: () => true }
    const release = holdLock(storage.locks, record.key + ":update")
    let told: unknown
    void checkSavedBlockValue({ ...coin }, record, options).then((answer) => (told = answer))
    await settle()
    expect(told).toEqual({ kind: "matched" })
    expect(record.read().results[0]?.check).toBeUndefined()
    release()
    await settle()
    expect(record.read().results[0]?.check).toEqual({ kind: "matched" })

    const refused = purchaseRecord(memoryStorage(), of, () => Promise.reject(new Error("Too long")))
    expect(await checkSavedBlockValue({ ...coin }, refused, options)).toEqual({ kind: "matched" })
    await settle()
    expect(reported).toHaveBeenCalledTimes(1)
  })
  const ask = async (checks: EcvrfSlotHashCheck[], active = () => true) => {
    let reads = 0
    const check = await checkBlockValue(
      { saved, slot: 1 },
      {
        read: async () => checks[Math.min(reads++, checks.length - 1)]!,
        sleep: async () => {},
        active,
      },
    )
    return { check, reads }
  }

  test("matches only when the SDK found it at both providers, after as many reads as it takes", async () => {
    for (const status of ["pending", "unreadable"] as const)
      expect(await ask([says(status), says(status), found])).toEqual({
        check: { kind: "matched" },
        reads: 3,
      })
  })

  /** Two providers whose answers follow a script, one entry per request. The last entry repeats. */
  type Broken = "no account" | "another owner" | "cut short"
  type Answer = "found" | "other" | "missing" | "expired" | "pending" | "silent" | Broken | Error
  const limited = new Error("429 Too Many Requests: ")
  const accepted = 1_000
  /** `skipped` of the `age` slots since the draw had no block. The value arrives `late` ms after the request. */
  const askProviders = async (
    script: Record<"solana" | "onfinality", Answer[]>,
    { age = 40, skipped = 0, late = 0 } = {},
  ) => {
    const asked = { solana: 0, onfinality: 0 }
    const slotHashes = (answer: Exclude<Answer, Error | "silent">) => {
      const rows = answer === "pending" ? 1 : 512
      const newest = accepted + { expired: 600, pending: -1 }[answer as string]! || accepted + age
      const data = Buffer.alloc(8 + 512 * 40)
      data.writeBigUInt64LE(BigInt(rows))
      for (let row = 0; row < rows; row++) {
        // A slot without a block has no row, so older slots move up.
        let slot = newest - row
        if (slot <= accepted + skipped) slot -= skipped
        if (answer === "missing" && slot <= accepted) slot -= 1
        data.writeBigUInt64LE(BigInt(slot), 8 + row * 40)
        data.fill(answer === "other" ? 2 : 1, 16 + row * 40, 48 + row * 40)
      }
      return data
    }
    let clock = 0
    const now = spyOn(Date, "now").mockImplementation(() => clock)
    const reading = spyOn(Connection.prototype, "getAccountInfoAndContext").mockImplementation(
      async function (this: Connection) {
        const name = this.rpcEndpoint.includes("onfinality") ? "onfinality" : "solana"
        const answer = script[name][Math.min(asked[name]++, script[name].length - 1)]!
        if (answer instanceof Error) throw answer
        if (answer === "silent") {
          queueMicrotask(() => jest.advanceTimersByTime(BLOCK_READ_MS))
          return new Promise<never>(() => {})
        }
        const context = { slot: accepted + age }
        if (answer === "no account") return { context, value: null }
        if (answer === "found") clock += late
        const owner =
          answer === "another owner"
            ? PublicKey.default
            : new PublicKey("Sysvar1111111111111111111111111111111111111")
        const data = slotHashes(answer).subarray(0, answer === "cut short" ? 48 : undefined)
        return { context, value: { owner, data, executable: false, lamports: 1 } }
      },
    )
    jest.useFakeTimers()
    try {
      const check = await checkBlockValue(
        { saved, slot: accepted },
        { sleep: async (ms) => void (clock += ms), active: () => true },
      )
      // An answer is kept because a finalized value never changes.
      for (const [account, commitment] of reading.mock.calls)
        expect([account, commitment]).toEqual([SYSVAR_SLOT_HASHES_PUBKEY, "finalized"])
      return { check, asked }
    } finally {
      jest.useRealTimers()
      reading.mockRestore()
      now.mockRestore()
    }
  }
  const unchecked = { kind: "unchecked" } as const

  test("asks each provider once when both answer", async () => {
    expect(await askProviders({ solana: ["found"], onfinality: ["found"] })).toEqual({
      check: { kind: "matched" },
      asked: { solana: 1, onfinality: 1 },
    })
  })

  for (const [failure, answer] of [
    ["is rate limited", limited],
    ["fails", new Error("503 Service Unavailable: ")],
    ["never answers", "silent"],
  ] as const) {
    test(`matches when each provider ${failure} in a different round`, async () => {
      expect(
        await askProviders({ solana: [answer, "found"], onfinality: ["found", answer] }),
      ).toEqual({ check: { kind: "matched" }, asked: { solana: 2, onfinality: 1 } })
    })

    test(`asks only the provider that ${failure} again, and one answer is never a match`, async () => {
      expect(await askProviders({ solana: ["found"], onfinality: [answer] })).toEqual({
        check: unchecked,
        asked: { solana: 1, onfinality: 6 },
      })
    })
  }

  test("stays unchecked when both providers are rate limited", async () => {
    expect(await askProviders({ solana: [limited], onfinality: [limited] })).toEqual({
      check: unchecked,
      asked: { solana: 6, onfinality: 6 },
    })
  })

  test("stops asking once the value has left the network", async () => {
    // A provider says so on a later visit.
    expect(await askProviders({ solana: ["expired"], onfinality: [limited] })).toEqual({
      check: unchecked,
      asked: { solana: 1, onfinality: 1 },
    })
    // The value was 440 slots old when the first provider answered: about 29 seconds are left.
    expect(await askProviders({ solana: ["found"], onfinality: [limited] }, { age: 440 })).toEqual({
      check: unchecked,
      asked: { solana: 1, onfinality: 2 },
    })
  })

  test("keeps asking while the value still has a row, however many slots had no block", async () => {
    // 520 slots old, but only 460 newer rows: 51 more blocks fit, about 20 seconds.
    const old = { age: 520, skipped: 60 }
    expect(await askProviders({ solana: ["found"], onfinality: [limited, "found"] }, old)).toEqual({
      check: { kind: "matched" },
      asked: { solana: 1, onfinality: 2 },
    })
    expect(await askProviders({ solana: ["found"], onfinality: [limited] }, old)).toEqual({
      check: unchecked,
      asked: { solana: 1, onfinality: 2 },
    })
    // With 37 more blocks the value leaves 14.8 seconds from now, before the next request.
    for (const [age, onfinality] of [
      [533, 2],
      [534, 1],
    ] as const)
      expect(
        await askProviders({ solana: ["found"], onfinality: [limited] }, { age, skipped: 60 }),
      ).toEqual({ check: unchecked, asked: { solana: 1, onfinality } })
  })

  test("counts the time the value has left from the request, not from a late answer", async () => {
    // 51 more blocks fit when the provider reads the value: 20.4 seconds. The next request goes out after 15.
    for (const [late, onfinality] of [
      [0, 2],
      [9_000, 1],
    ] as const)
      expect(
        await askProviders(
          { solana: ["found"], onfinality: [limited] },
          { age: 520, skipped: 60, late },
        ),
      ).toEqual({ check: unchecked, asked: { solana: 1, onfinality } })
  })

  test("does not ask providers that disagree again until they match", async () => {
    for (const other of ["other", "missing"] as const)
      expect(await askProviders({ solana: ["found"], onfinality: [other, "found"] })).toEqual({
        check: unchecked,
        asked: { solana: 1, onfinality: 1 },
      })
  })

  for (const broken of ["no account", "another owner", "cut short"] as const)
    test(`asks again after a broken reply (${broken}), and matches`, async () => {
      expect(await askProviders({ solana: ["found"], onfinality: [broken, "found"] })).toEqual({
        check: { kind: "matched" },
        asked: { solana: 1, onfinality: 2 },
      })
    })

  test("asks a provider that has not reached the slot again", async () => {
    expect(await askProviders({ solana: ["found"], onfinality: ["pending", "found"] })).toEqual({
      check: { kind: "matched" },
      asked: { solana: 1, onfinality: 2 },
    })
  })

  test("contradicts the draw only when both providers do", async () => {
    expect(await ask([says("mismatch")])).toEqual({
      check: { kind: "mismatched", value: bs58.encode(Buffer.from(hash(2), "hex")) },
      reads: 1,
    })
    expect((await ask([says("mismatch", both(null))])).check).toEqual({
      kind: "mismatched",
      value: null,
    })
  })

  test("stays unchecked when time or reads run out, never a mismatch", async () => {
    for (const status of ["expired", "conflict"] as const)
      expect(await ask([says(status)])).toEqual({ check: { kind: "unchecked" }, reads: 1 })
    for (const status of ["pending", "unreadable"] as const) {
      const { check, reads } = await ask([says(status)])
      expect(check).toEqual({ kind: "unchecked" })
      expect(reads).toBeGreaterThan(1)
      expect(reads).toBeLessThan(10)
    }
  })

  test("gives no answer to a page the buyer left", async () => {
    expect((await ask([found], () => false)).check).toBeNull()
  })

  test("is saved with the coin, in the form the page shows", async () => {
    const tab = await visit()
    await tab.press()
    await tab.chain.settle()
    await tab.tick()
    expect(tab.delivered[0]!.blockValue).toBe(bs58.encode(Buffer.alloc(32, 6)))
  })
})
