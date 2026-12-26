// A chain in memory that runs one purchase of the draw program: enough of the RPC for the real SDK to build,
// read and verify it. Digests follow the program, so a result here passes the same checks as one on Devnet.
import { BN, Program } from "@anchor-lang/core"
import { proveVRF, publicKeyFromSeed, vrfProofToHash } from "@collectorcrypt/ecvrf"
import { ed25519 } from "@noble/curves/ed25519"
import {
  Connection,
  Ed25519Program,
  SystemProgram,
  Keypair,
  PublicKey,
  SendTransactionError,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js"
import bs58 from "bs58"

import {
  assetAddress,
  closeEcvrfTicketInstruction,
  digest,
  ecvrfConfigAddress,
  ecvrfInput,
  ecvrfRecordAddress,
  ecvrfWinner,
  encodeEcvrfQuote,
  encodeTimedRequestId,
  gachaProgram,
  machineTicket,
  poolAddress,
  requestEcvrfInstructions,
} from "../src/contracts/idl/sdk/gacha.mts"
import idl from "../src/contracts/idl/sdk/idl/gacha.json" with { type: "json" }
import paymentsIdl from "../src/contracts/idl/sdk/idl/payments.json" with { type: "json" }
import {
  decodeQuote,
  nativeMint,
  paidConfigAddress,
  programId as paymentsProgram,
  type SignedQuote,
} from "../src/contracts/idl/sdk/payments.mts"

export const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"
const offline = { connection: new Connection("http://127.0.0.1:1") }
const gacha = new Program(idl, offline).coder
const payments = new Program(paymentsIdl, offline).coder
const TIMEOUT = 96

const le64 = (value: number | bigint) => {
  const bytes = Buffer.alloc(8)
  bytes.writeBigUInt64LE(BigInt(value))
  return bytes
}
const key = (address: PublicKey) => address.toBytes()
const bytes = (value: Uint8Array | number[]) => Array.from(value)

export function assertWalletLamports(wallet: PublicKey) {
  // Lighthouse AssertAccountInfo, silent, lamports >= 0.
  return new TransactionInstruction({
    programId: new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"),
    keys: [{ pubkey: wallet, isSigner: false, isWritable: false }],
    data: Buffer.concat([Buffer.from([5, 0, 0]), le64(0), Buffer.from([4])]),
  })
}

export type RefusalCode = 6009 | 6012 | 7003 | 7005

export function fixtureRpcError(error: unknown) {
  // The receiving Connection wraps the wire message itself.
  const { message, logs } =
    error instanceof SendTransactionError
      ? error.transactionError
      : (error as { message: string; logs?: string[] })
  return { code: -32002, message, data: { err: {}, logs } }
}

type Inner = {
  index: number
  instructions: { programIdIndex: number; accounts: number[]; data: string; stackHeight: number }[]
}
type Tx = {
  slot: number
  err: unknown
  transaction: Transaction
  signature: string
  innerCount?: number
  logMessages?: string[]
}
type PublicDrawOptions = { cpi?: boolean; extraByte?: boolean }

function trace(tx: Tx): {
  instructions: ReturnType<Transaction["compileMessage"]>["instructions"]
  innerInstructions: Inner[]
} {
  const { instructions } = tx.transaction.compileMessage()
  if (!tx.innerCount) return { instructions, innerInstructions: [] }
  const outerCount = instructions.length - tx.innerCount
  return {
    instructions: instructions.slice(0, outerCount),
    innerInstructions: [
      {
        index: outerCount - 1,
        instructions: instructions.slice(outerCount).map((ix, index) => ({
          ...ix,
          stackHeight: index + 2,
        })),
      },
    ],
  }
}

function eventLogs(...events: [string, object][]) {
  return [
    `Program ${gachaProgram.toBase58()} invoke [1]`,
    ...events.map(([name, data]) => {
      const camelCase = name[0]!.toLowerCase() + name.slice(1)
      const encoded = Buffer.concat([
        digest("event:" + name).subarray(0, 8),
        gacha.types.encode(camelCase, data),
      ])
      return "Program data: " + encoded.toString("base64")
    }),
    `Program ${gachaProgram.toBase58()} success`,
  ]
}

export function testChain(options: { buyer?: PublicKey } = {}) {
  const wallet = Keypair.generate()
  const buyer = options.buyer ?? wallet.publicKey
  const quoteSigner = Keypair.generate()
  const treasury = Keypair.generate().publicKey
  const vrfSeed = new Uint8Array(32).fill(7)
  const publicKey = publicKeyFromSeed(vrfSeed)
  const deployment = Buffer.alloc(32, 1)
  const root = Buffer.alloc(32, 3)
  const available = (1n << 100n) - 1n

  let slot = 1_000
  let blockHeight = 900
  let seeded = 100
  let stock = available
  let configured = true
  let queued = 0
  let settled = 0
  let accountsClosed = false
  /** Sent by this chain's buyer. */
  const transactions: Tx[] = []
  const accounts = new Map<string, { owner: PublicKey; data: Buffer }>()
  type Ticket = Record<string, unknown> & { requestId: number[]; seed: number[] }
  let purchase:
    | { ticket: Ticket; record: Record<string, unknown>; address: PublicKey; quote: Buffer }
    | undefined

  async function store() {
    const put = async (address: PublicKey, owner: PublicKey, data: Promise<Buffer>) =>
      accounts.set(address.toBase58(), { owner, data: await data })
    await put(
      poolAddress,
      gachaProgram,
      gacha.accounts.encode("pool", {
        admin: treasury,
        seeded,
        settled,
        root: bytes(root),
        available: new BN(stock.toString()),
        queue: Array.from({ length: queued }, () => treasury),
      }),
    )
    await put(
      paidConfigAddress,
      paymentsProgram,
      payments.accounts.encode("paidConfig", {
        admin: treasury,
        quoteSigner: quoteSigner.publicKey,
        treasury,
      }),
    )
    const config = ecvrfConfigAddress(poolAddress)
    if (configured)
      await put(
        config,
        gachaProgram,
        gacha.accounts.encode("ecvrfConfig", {
          deployment: bytes(deployment),
          publicKey: bytes(publicKey),
        }),
      )
    else accounts.delete(config.toBase58())
    if (!purchase || accountsClosed) return
    await put(purchase.address, gachaProgram, gacha.accounts.encode("ticket", purchase.ticket))
    await put(
      ecvrfRecordAddress(purchase.address),
      gachaProgram,
      gacha.accounts.encode("ecvrfRecord", purchase.record),
    )
  }

  function snapshotDigest() {
    const mask = Buffer.concat([le64(stock & ((1n << 64n) - 1n)), le64(stock >> 64n)])
    const weights = Buffer.alloc(16)
    weights.writeUInt32LE(1)
    return digest(
      "luster/gacha/ecvrf/snapshot/1",
      [0],
      root,
      le64(0),
      mask,
      Buffer.alloc(48),
      weights,
    )
  }

  /** Puts a signed purchase on the chain, as the program would. */
  async function land(transaction: Transaction, signature: string, err: unknown = null) {
    slot += 1
    transactions.push({ slot, err, transaction, signature })
    if (err !== null) return
    const index = transaction.instructions.findIndex((ix) => ix.programId.equals(gachaProgram))
    const request = transaction.instructions[index]
    if (
      !request ||
      !transaction.instructions[index - 1]?.programId.equals(Ed25519Program.programId)
    )
      throw new Error("Purchase is missing the preceding verifier")
    const requestId = request.data.subarray(40, 56)
    const quote = request.data.subarray(-168)
    const address = request.keys[1]!.pubkey
    const signed = decodeQuote(quote)
    const snapshot = snapshotDigest()
    const binding = digest(
      "luster/gacha/ecvrf/quote/1",
      key(gachaProgram),
      deployment,
      key(poolAddress),
      key(address),
      key(signed.buyer),
      requestId,
      publicKey,
      snapshot,
      key(treasury),
      le64(TIMEOUT),
      key(PublicKey.default),
      le64(0),
    )
    const quoteDigest = digest(quote)
    const seed = digest("luster/gacha/ecvrf/admission/2", binding, quoteDigest, le64(slot))
    purchase = {
      address,
      quote: Buffer.from(quote),
      ticket: {
        pool: poolAddress,
        buyer: signed.buyer,
        requestId: bytes(requestId),
        bump: 1,
        oddsVersion: new BN(0),
        seed: bytes(seed),
        randomness: ecvrfRecordAddress(address),
        deadlineSlot: new BN(slot + TIMEOUT),
        paymentMint: nativeMint,
        amount: new BN(signed.amount.toString()),
        treasury,
        claimed: false,
        state: { pending: {} },
        asset: PublicKey.default,
        tier: 0,
        position: 0,
        declaredValue: new BN(0),
        buybackAmount: new BN(0),
        buybackUntil: new BN(0),
        availableBefore: [new BN(stock.toString()), new BN(0), new BN(0), new BN(0)],
        weights: [1, 0, 0, 0],
      },
      record: {
        receipt: address,
        deployment: bytes(deployment),
        publicKey: bytes(publicKey),
        root: bytes(root),
        snapshot: bytes(snapshot),
        quoteDigest: bytes(quoteDigest),
        acceptedSlot: new BN(slot),
        timeout: new BN(TIMEOUT),
        poolMint: PublicKey.default,
        poolPrice: new BN(0),
        settlement: null,
      },
    }
    accountsClosed = false
    transactions.at(-1)!.logMessages = eventLogs(
      [
        "DrawRequested",
        {
          ...purchase.ticket,
          receipt: address,
          version: new BN(0),
          ticketPrice: new BN(0),
        },
      ],
      [
        "EcvrfBound",
        {
          ...purchase.record,
          available: purchase.ticket.availableBefore,
          weights: purchase.ticket.weights,
          quoteBinding: bytes(binding),
          proceeds: treasury,
          quoteSigner: quoteSigner.publicKey,
        },
      ],
    )
    queued += 1
    await store()
  }

  async function follow(
    name: string,
    args: object,
    keys: PublicKey[],
    after: number,
    { cpi, extraByte }: PublicDrawOptions = {},
    packet?: TransactionInstruction,
  ) {
    slot += after
    const payer = Keypair.generate()
    const primary = new TransactionInstruction({
      programId: gachaProgram,
      keys: keys.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })),
      data: gacha.instruction.encode(name, args),
    })
    if (extraByte) primary.data = Buffer.concat([primary.data, Buffer.from([0])])
    const wrapper = cpi
      ? [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: keys[0]!, lamports: 0 })]
      : []
    const transaction = new Transaction({
      feePayer: payer.publicKey,
      blockhash: bs58.encode(Buffer.alloc(32, 9)),
      lastValidBlockHeight: 1,
    }).add(...wrapper, primary, ...(packet ? [packet] : []))
    transaction.sign(payer)
    const signature = bs58.encode(transaction.signature!)
    transactions.push({
      slot,
      err: null,
      transaction,
      signature,
      innerCount: Number(!!cpi) + Number(!!packet),
    })
    return signature
  }

  const rpc = {
    rpcEndpoint: "http://127.0.0.1:1",
    getGenesisHash: async () => GENESIS,
    getSlot: async () => slot,
    getLatestBlockhash: async () => ({
      blockhash: bs58.encode(Buffer.alloc(32, 8)),
      lastValidBlockHeight: blockHeight + 150,
    }),
    getEpochInfo: async () => ({ blockHeight, absoluteSlot: slot }),
    async getAccountInfo(address: PublicKey) {
      return accounts.get(address.toBase58()) ?? null
    },
    getAccountInfoAndContext: async (address: PublicKey) => ({
      context: { slot },
      value: accounts.get(address.toBase58()) ?? null,
    }),
    getMultipleAccountsInfoAndContext: async (addresses: PublicKey[]) => ({
      context: { slot },
      value: addresses.map((address) => accounts.get(address.toBase58()) ?? null),
    }),
    getSignatureStatuses: async ([signature]: string[]) => {
      const tx = transactions.find((tx) => tx.signature === signature)
      return {
        context: { slot },
        value: [tx ? { slot: tx.slot, err: tx.err, confirmationStatus: "finalized" } : null],
      }
    },
    async getTransaction(signature: string) {
      const tx = transactions.find((tx) => tx.signature === signature)
      if (!tx) return null
      const message = tx.transaction.compileMessage()
      const { instructions, innerInstructions } = trace(tx)
      message.instructions = instructions
      return {
        slot: tx.slot,
        meta: { err: tx.err, innerInstructions, logMessages: tx.logMessages },
        transaction: { message, signatures: [signature] },
      }
    },
    getSignaturesForAddress: async (address: PublicKey, { before }: { before?: string }) =>
      before
        ? []
        : transactions
            .filter(({ transaction }) =>
              transaction.compileMessage().accountKeys.some((account) => account.equals(address)),
            )
            .map(({ signature, slot, err }) => ({ signature, slot, err }))
            .reverse(),
    sendRawTransaction: async (raw: Uint8Array): Promise<string> => {
      calls.sent += 1
      const transaction = Transaction.from(raw)
      const signature = bs58.encode(transaction.signature!)
      const failure = network.send
      network.send = undefined
      if (typeof failure === "number")
        throw new SendTransactionError({
          action: "simulate",
          signature: "",
          transactionMessage: `Transaction simulation failed: custom program error: 0x${failure.toString(16)}`,
          logs: [
            `Program ${gachaProgram.toBase58()} invoke [1]`,
            `Program ${gachaProgram.toBase58()} failed: custom program error: 0x${failure.toString(16)}`,
          ],
        })
      if (failure === "lost") throw new TypeError("Failed to fetch")
      await land(transaction, signature)
      if (failure === "duplicate")
        throw new SendTransactionError({
          action: "simulate",
          signature: "",
          transactionMessage:
            "Transaction simulation failed: This transaction has already been processed",
        })
      if (failure === "lostAnswer") throw new TypeError("Failed to fetch")
      return signature
    },
  }
  const calls = { sent: 0 }
  /** How the next send ends: refused by the program, lost before or after it arrives, or sent twice. */
  const network: { send?: RefusalCode | "lost" | "lostAnswer" | "duplicate" } = {}

  return {
    buyer,
    wallet,
    /** The values behind a purchase, for a reader outside the tests. */
    facts: {
      deployment: deployment.toString("hex"),
      publicKey: Buffer.from(publicKey).toString("hex"),
      root: root.toString("hex"),
      available: available.toString(),
      treasury: treasury.toBase58(),
      timeoutSlots: TIMEOUT,
    },
    quoteSigner,
    calls,
    network,
    rpc,
    connection: rpc as unknown as Connection,
    ready: store,
    slot: () => slot,
    /** The answer of `getTransaction` as an RPC writes it. */
    transaction(signature: string) {
      const tx = transactions.find((tx) => tx.signature === signature)
      if (!tx) return null
      const message = tx.transaction.compileMessage()
      const { instructions, innerInstructions } = trace(tx)
      return {
        slot: tx.slot,
        blockTime: 1,
        version: "legacy",
        meta: {
          err: tx.err,
          fee: 0,
          innerInstructions,
          preBalances: [],
          postBalances: [],
          logMessages: tx.logMessages ?? [],
        },
        transaction: {
          signatures: [signature],
          message: {
            header: message.header,
            accountKeys: message.accountKeys.map((account) => account.toBase58()),
            recentBlockhash: message.recentBlockhash,
            instructions,
          },
        },
      }
    },
    async quote(
      { requestId, price }: { requestId: string; price: number },
      { left = 90, serverTime = 1_800_000_000 } = {},
    ): Promise<SignedQuote & { serverTime: number }> {
      const quote = await encodeEcvrfQuote(rpc as unknown as Connection, poolAddress, {
        buyer: buyer,
        mint: nativeMint,
        amount: price,
        expiresAt: serverTime + left,
        requestId:
          requestId.length === 16
            ? encodeTimedRequestId(serverTime + left, Buffer.from(requestId, "hex"))
            : Buffer.from(requestId, "hex"),
      })
      return {
        quote,
        signature: ed25519.sign(quote, quoteSigner.secretKey.slice(0, 32)),
        quoteSigner: quoteSigner.publicKey,
        serverTime,
      }
    },
    sign: async (message: Uint8Array) => {
      const transaction = Transaction.from(message)
      transaction.partialSign(wallet)
      return Uint8Array.from(transaction.serialize({ requireAllSignatures: false }))
    },
    async set(change: { stock?: bigint; seeded?: number; configured?: boolean; busy?: boolean }) {
      stock = change.stock ?? stock
      seeded = change.seeded ?? seeded
      configured = change.configured ?? configured
      if (change.busy !== undefined) queued = settled + Number(change.busy)
      await store()
    },
    async startLegacy(price: number) {
      // The earlier Web tab used 16 random bytes, with no encoded expiry.
      const nonce = Buffer.alloc(16, 7)
      const requestId = nonce.toString("hex")
      const quote = await this.quote({ requestId, price })
      const { blockhash, lastValidBlockHeight } = await rpc.getLatestBlockhash()
      const transaction = new Transaction({ feePayer: buyer, blockhash, lastValidBlockHeight }).add(
        ...(await requestEcvrfInstructions(
          rpc as unknown as Connection,
          poolAddress,
          buyer,
          nonce,
          quote,
        )),
      )
      transaction.sign(wallet)
      const signature = bs58.encode(transaction.signature!)
      await land(transaction, signature)
      const ticket = machineTicket(poolAddress, buyer, nonce).toBase58()
      return { ticket, signature, requestId, paid: price, lastValidBlockHeight }
    },
    /** Moves the chain without another purchase. */
    pass({ slots = 0, blocks = 0 }) {
      slot += slots
      blockHeight += blocks
    },
    removePurchaseAccounts() {
      if (!purchase) throw new Error("No purchase to close")
      accountsClosed = true
      accounts.delete(purchase.address.toBase58())
      accounts.delete(ecvrfRecordAddress(purchase.address).toBase58())
    },
    pruneHistory() {
      transactions.length = 0
    },
    /** The signed purchase lands in a block and the program refuses it there. */
    refuseInBlock: (raw: Uint8Array) => {
      const transaction = Transaction.from(raw)
      return land(transaction, bs58.encode(transaction.signature!), {
        InstructionError: [1, { Custom: 7005 }],
      })
    },
    async settle({ after = 5, ...options }: PublicDrawOptions & { after?: number } = {}) {
      const { ticket, record, address } = purchase!
      const slotHash = Buffer.alloc(32, 6)
      const input = ecvrfInput(Buffer.from(ticket.seed).toString("hex"), slotHash.toString("hex"))
      const { proof } = proveVRF(vrfSeed, input)
      const output = Buffer.from(vrfProofToHash(proof))
      const { position } = ecvrfWinner(
        {
          kind: "inventory",
          root: root.toString("hex"),
          oddsVersion: "0",
          masks: [stock.toString(), "0", "0", "0"],
          weights: [1, 0, 0, 0],
        },
        output,
      )
      const asset = assetAddress(position)
      const signature = await follow(
        "settleEcvrf",
        { proof: bytes(proof) },
        [
          treasury,
          address,
          ecvrfRecordAddress(address),
          buyer,
          poolAddress,
          gachaProgram,
          gachaProgram,
          treasury,
          asset,
        ],
        after,
        options,
      )
      Object.assign(ticket, { state: { won: {} }, asset, position })
      const delivery = {
        proof: bytes(proof),
        output: bytes(output),
        commitment: bytes(
          digest(
            "luster/gacha/ecvrf/commit/2",
            key(gachaProgram),
            deployment,
            key(poolAddress),
            key(address),
            publicKey,
            input,
            record.snapshot as number[],
            proof,
            output,
            [0],
            [position],
            key(asset),
          ),
        ),
        prize: asset,
        slot: new BN(slot),
        slotHash: bytes(slotHash),
      }
      record.settlement = delivery
      transactions.at(-1)!.logMessages = eventLogs([
        "EcvrfDelivered",
        { ...delivery, receipt: address, asset, tier: 0, position },
      ])
      settled += 1
      await store()
      return { signature, position }
    },
    async refund(options: PublicDrawOptions = {}) {
      const { ticket, address } = purchase!
      const signature = await follow(
        "refundEcvrf",
        {},
        [address, ecvrfRecordAddress(address), poolAddress],
        TIMEOUT,
        options,
      )
      ticket.state = { refunded: {} }
      settled += 1
      await store()
      return signature
    },
    async close(options: PublicDrawOptions = {}) {
      const { address } = purchase!
      const recordKey = ecvrfRecordAddress(address)
      const close = await closeEcvrfTicketInstruction(rpc as unknown as Connection, address, buyer)
      const event = Buffer.alloc(919)
      Buffer.from("e445a52e51cb9a1d", "hex").copy(event)
      digest("event:EcvrfTicketClosed").copy(event, 8, 0, 8)
      event[16] = 1
      event.writeUInt32LE(381, 17)
      accounts.get(address.toBase58())!.data.copy(event, 21)
      event.writeUInt32LE(505, 402)
      accounts.get(recordKey.toBase58())!.data.copy(event, 406)
      event.writeBigUInt64LE(2_940_650n, 911)
      const signature = await follow(
        "closeEcvrfTicket",
        {},
        close.keys.map(({ pubkey }) => pubkey),
        150,
        options,
        new TransactionInstruction({
          programId: gachaProgram,
          keys: [close.keys[3]!],
          data: event,
        }),
      )
      accountsClosed = true
      accounts.delete(address.toBase58())
      accounts.delete(recordKey.toBase58())
      return signature
    },
    async claim(recipient = buyer, options: PublicDrawOptions = {}) {
      const { ticket, address } = purchase!
      const signature = await follow(
        "claimPayment",
        {},
        [poolAddress, address, buyer, recipient, gachaProgram],
        1,
        options,
      )
      ticket.claimed = true
      await store()
      return signature
    },
  }
}

/** What a browser keeps between visits. `full` refuses to save, as a private window can. */
export function memoryStorage(full = false) {
  const values = new Map<string, string>()
  /** Tabs that share this storage share its locks. */
  const locks = tabLocks()
  return {
    values,
    locks,
    /** One update at a time, without the wait after a write that only a real browser needs. */
    alone: (name: string, update: () => boolean) => locks.request(name, {}, update),
    getItem: (key: string) => values.get(key) ?? null,
    setItem(key: string, value: string) {
      if (full) throw new DOMException("Full", "QuotaExceededError")
      values.set(key, value)
    },
    removeItem: (key: string) => void values.delete(key),
  }
}

/** The Web Locks of one browser, for exclusive requests: one holder per name until its answer settles, the others in order. */
export function tabLocks() {
  /** Who waits behind the holder. A name without an entry is free. */
  const queues = new Map<string, (() => void)[]>()
  return {
    async request<T>(
      name: string,
      { ifAvailable = false, signal }: { ifAvailable?: boolean; signal?: AbortSignal },
      run: (held: { name: string } | null) => T | Promise<T>,
    ): Promise<T> {
      signal?.throwIfAborted()
      const queue = queues.get(name)
      if (queue && ifAvailable) return run(null)
      if (queue)
        await new Promise<void>((granted, reject) => {
          queue.push(granted)
          // As in a browser, giving up only takes back a request that still waits.
          signal?.addEventListener("abort", () => {
            const place = queue.indexOf(granted)
            if (place < 0) return
            queue.splice(place, 1)
            reject(signal.reason)
          })
        })
      else {
        queues.set(name, [])
        await Promise.resolve()
      }
      try {
        return await run({ name })
      } finally {
        const next = queues.get(name)!.shift()
        if (next) next()
        else queues.delete(name)
      }
    },
  }
}

/** Another tab that holds this lock until the returned function is called. */
export function holdLock(locks: ReturnType<typeof tabLocks>, name: string) {
  const held = Promise.withResolvers<void>()
  void locks.request(name, {}, () => held.promise)
  return held.resolve
}
