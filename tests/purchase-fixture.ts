// A chain in memory that runs one purchase of the draw program: enough of the RPC for the real SDK to build,
// read and verify it. Digests follow the program, so a result here passes the same checks as one on Devnet.
import { BN, Program } from "@anchor-lang/core"
import { proveVRF, publicKeyFromSeed, vrfProofToHash } from "@collectorcrypt/ecvrf"
import { ed25519 } from "@noble/curves/ed25519"
import {
  Connection,
  Keypair,
  PublicKey,
  SendTransactionError,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js"
import bs58 from "bs58"

import {
  assetAddress,
  digest,
  ecvrfConfigAddress,
  ecvrfInput,
  ecvrfRecordAddress,
  ecvrfWinner,
  encodeEcvrfQuote,
  gachaProgram,
  poolAddress,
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

export type RefusalCode = 6009 | 6012 | 7003 | 7005
type Tx = { slot: number; err: unknown; transaction: Transaction; signature: string }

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
    if (!purchase) return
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
    const request = transaction.instructions[1]!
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
    queued += 1
    await store()
  }

  async function follow(name: string, args: object, keys: PublicKey[], after: number) {
    slot += after
    const payer = Keypair.generate()
    const transaction = new Transaction({
      feePayer: payer.publicKey,
      blockhash: bs58.encode(Buffer.alloc(32, 9)),
      lastValidBlockHeight: 1,
    }).add(
      new TransactionInstruction({
        programId: gachaProgram,
        keys: keys.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })),
        data: gacha.instruction.encode(name, args),
      }),
    )
    transaction.sign(payer)
    const signature = bs58.encode(transaction.signature!)
    transactions.push({ slot, err: null, transaction, signature })
    return signature
  }

  const rpc = {
    rpcEndpoint: "http://127.0.0.1:1",
    getGenesisHash: async () => GENESIS,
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
      return {
        slot: tx.slot,
        meta: { err: tx.err, innerInstructions: [] },
        transaction: { message: tx.transaction.compileMessage(), signatures: [signature] },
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
          transactionMessage: `Transaction simulation failed: Error processing Instruction 2: custom program error: 0x${failure.toString(16)}`,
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
      return {
        slot: tx.slot,
        blockTime: 1,
        version: "legacy",
        meta: {
          err: tx.err,
          fee: 0,
          innerInstructions: [],
          preBalances: [],
          postBalances: [],
          logMessages: [],
        },
        transaction: {
          signatures: [signature],
          message: {
            header: message.header,
            accountKeys: message.accountKeys.map((account) => account.toBase58()),
            recentBlockhash: message.recentBlockhash,
            instructions: message.instructions,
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
        requestId: Uint8Array.from(Buffer.from(requestId, "hex")),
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
    /** Moves the chain without another purchase. */
    pass({ slots = 0, blocks = 0 }) {
      slot += slots
      blockHeight += blocks
    },
    /** The signed purchase lands in a block and the program refuses it there. */
    refuseInBlock: (raw: Uint8Array) => {
      const transaction = Transaction.from(raw)
      return land(transaction, bs58.encode(transaction.signature!), {
        InstructionError: [1, { Custom: 7005 }],
      })
    },
    async settle({ after = 5 } = {}) {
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
      )
      Object.assign(ticket, { state: { won: {} }, asset, position })
      record.settlement = {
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
      settled += 1
      await store()
      return { signature, position }
    },
    async refund() {
      const { ticket, address } = purchase!
      const signature = await follow(
        "refundEcvrf",
        {},
        [address, ecvrfRecordAddress(address), poolAddress],
        TIMEOUT,
      )
      ticket.state = { refunded: {} }
      settled += 1
      await store()
      return signature
    },
    async claim(recipient = buyer) {
      const { ticket, address } = purchase!
      const signature = await follow(
        "claimPayment",
        {},
        [poolAddress, address, buyer, recipient, gachaProgram],
        1,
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
