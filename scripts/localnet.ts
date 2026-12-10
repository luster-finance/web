// A local chain for the marketplace and the live feed: a Solana test validator with the Luster programs, a
// seeded Demo Collection pool, a few settled draws, an initialized market and the indexer following it.
//
//   CONTRACTS_DIR=../contracts bun scripts/localnet.ts
//
// CONTRACTS_DIR is a checkout of luster-finance/contracts with the programs built (`just build`) and
// dependencies installed. The programs are sBPF v3, so the validator must be Agave 4.4.2 or newer, as contracts
// pins it; SOLANA_TEST_VALIDATOR names the binary when the one on PATH is older. Third-party programs must
// already be cached locally. The script stays up until interrupted and writes the addresses and
// test keys of this run to .local/localnet.json (ignored by git) for the Playwright suite.
import { spawn, type ChildProcess } from "node:child_process"
import { createHash, createPrivateKey, sign } from "node:crypto"
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

import {
  ComputeBudgetProgram,
  Connection,
  Ed25519Program,
  Keypair,
  PublicKey,
  SystemProgram,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js"

import idl from "../src/contracts/idl/marketplace.json" with { type: "json" }
import {
  assetAddress,
  collectionAddress,
  digest,
  initializeInventory,
  inventoryProgram,
  inventorySize,
  nextSettlement,
  oracleNetwork,
  oraoProgram,
  poolAddress,
  readReceipt,
  readPool,
  receiptAddress,
  requestInstructions,
  seedInstruction,
} from "../src/contracts/inventory-draw.ts"
import { coreProgram, marketplace } from "../src/contracts/marketplace.ts"
import {
  initializePaidInstruction,
  programId as paymentsProgram,
} from "../src/contracts/payments.ts"
import { asset } from "../src/inventory/metadata.ts"
import { quote } from "../worker/quote.ts"

const contracts = resolve(process.env.CONTRACTS_DIR ?? "../contracts")
const port = Number(process.env.LOCALNET_PORT ?? 18999)
const indexerPort = Number(process.env.LOCALNET_INDEXER_PORT ?? port + 60)
const rpc = `http://127.0.0.1:${port}`
const indexer = `http://127.0.0.1:${indexerPort}`
const stateFile = resolve(process.env.LOCALNET_STATE ?? ".local/localnet.json")
const marketProgram = new PublicKey(idl.address)
/** How many coins each test wallet draws before the market opens. */
const lastTicket = process.env.LOCALNET_LAST_TICKET === "1"
const DRAWS = lastTicket ? { seller: inventorySize - 1, buyer: 0 } : { seller: 4, buyer: 1 }

function program(name: string) {
  const file = join(contracts, "target/deploy", name + ".so")
  if (!existsSync(file))
    throw new Error(`${file} is missing. Build the programs in ${contracts} (just build).`)
  return file
}
// Metaplex Core and ORAO VRF are not Luster programs: the validator loads the same pinned binaries as the
// contracts test suite, from its cache when it has one.
function external(name: string, sha256: string) {
  const cached = join(contracts, ".demo/nft", name)
  const file = existsSync(cached) ? cached : resolve(".local", name)
  if (!existsSync(file))
    throw new Error(`Localnet needs the pinned ${name} in ${cached} or ${file}`)
  const actual = createHash("sha256").update(readFileSync(file)).digest("hex")
  if (actual !== sha256) throw new Error(`${file} has an unexpected checksum`)
  return file
}

const children: ChildProcess[] = []
const scratch = mkdtempSync(join(tmpdir(), "luster-localnet-"))
let ownsState = false
let stopping = false
function stop(code = 0) {
  if (stopping) return
  stopping = true
  for (const child of children) child.kill("SIGTERM")
  if (ownsState) rmSync(stateFile, { force: true })
  rmSync(scratch, { recursive: true, force: true })
  process.exit(code)
}
process.once("SIGINT", () => stop())
process.once("SIGTERM", () => stop())

async function until(what: string, check: (signal: AbortSignal) => Promise<boolean>, seconds = 60) {
  const deadline = Date.now() + seconds * 1000
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${what}`)), seconds * 1000)
  })
  try {
    while (Date.now() < deadline) {
      if (await Promise.race([check(controller.signal).catch(() => false), timeout])) return
      await Bun.sleep(250)
    }
    throw new Error(`Timed out waiting for ${what}`)
  } finally {
    controller.abort()
    clearTimeout(timer)
  }
}

const payer = Keypair.generate()
const oracle = Keypair.generate()
const wallets = { seller: Keypair.generate(), buyer: Keypair.generate() }
const treasury = Keypair.generate().publicKey
const paymentTreasury = Keypair.generate().publicKey
const connection = new Connection(rpc, "confirmed")
const send = (signer: Keypair, ...instructions: TransactionInstruction[]) =>
  sendAndConfirmTransaction(
    connection,
    new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }),
      ...instructions,
    ),
    [signer],
    { commitment: "confirmed" },
  )

const meta = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({
  pubkey,
  isWritable,
  isSigner,
})
const oracleInstruction = (name: string, keys: ReturnType<typeof meta>[], args = Buffer.alloc(0)) =>
  new TransactionInstruction({
    programId: oraoProgram,
    keys,
    data: Buffer.concat([digest("global:" + name).subarray(0, 8), args]),
  })
// The local ORAO network has one oracle, held here: it answers a request by signing its seed.
async function fulfill(buyer: PublicKey, seed: Uint8Array, randomness: PublicKey) {
  const signature = sign(
    null,
    seed,
    createPrivateKey({
      format: "der",
      type: "pkcs8",
      key: Buffer.concat([
        Buffer.from("302e020100300506032b657004220420", "hex"),
        oracle.secretKey.subarray(0, 32),
      ]),
    }),
  )
  await send(
    payer,
    Ed25519Program.createInstructionWithPublicKey({
      publicKey: oracle.publicKey.toBytes(),
      message: seed,
      signature,
    }),
    oracleInstruction("fulfill_v2", [
      meta(payer.publicKey, true, true),
      meta(SYSVAR_INSTRUCTIONS_PUBKEY),
      meta(oracleNetwork, true),
      meta(randomness, true),
      meta(buyer, true),
      meta(SystemProgram.programId),
    ]),
  )
}

/** Request, fulfill, settle, and read the receipt back from the local programs. */
async function draw(buyer: Keypair, paid: boolean) {
  const requestId = crypto.getRandomValues(new Uint8Array(16))
  const offer =
    paid &&
    (await quote(
      {
        COINGECKO_PLAN: "mock",
        INVENTORY_PROGRAM_ID: inventoryProgram.toBase58(),
        QUOTE_SIGNING_KEY: JSON.stringify([...payer.secretKey]),
        QUOTE_RECIPIENT: paymentTreasury.toBase58(),
      },
      {
        token: "sol",
        cluster: "devnet",
        buyer: buyer.publicKey.toBase58(),
        requestId: Buffer.from(requestId).toString("hex"),
      },
    ))
  if (offer && !offer.payable) throw new Error("Local ticket has no payable quote")
  const before = await connection.getBalance(paymentTreasury)
  const signed = offer
    ? {
        quote: Buffer.from(offer.quote.bytes, "base64"),
        signature: Buffer.from(offer.quote.signature, "base64"),
        quoteSigner: payer.publicKey,
      }
    : null
  await send(buyer, ...(await requestInstructions(connection, buyer.publicKey, requestId, signed)))
  const address = receiptAddress(buyer.publicKey, requestId)
  const receipt = await readReceipt(connection, address)
  if (!receipt) throw new Error("The request left no receipt")
  await fulfill(buyer.publicKey, Uint8Array.from(receipt.seed), receipt.randomness)
  const settlement = await nextSettlement(connection, payer.publicKey)
  if (!settlement?.receipt.equals(address)) throw new Error("Unexpected settlement queue")
  await send(payer, settlement.instruction)
  const final = await readReceipt(connection, address)
  if (final?.serial !== settlement.serial || !final.buyer.equals(buyer.publicKey))
    throw new Error("Settled receipt does not match the draw")
  if (
    offer &&
    (final.amount.toString() !== offer.quote.amount ||
      BigInt((await connection.getBalance(paymentTreasury)) - before) !==
        BigInt(offer.quote.amount))
  )
    throw new Error("Paid draw receipt or treasury balance differs from the signed quote")
  return settlement.serial
}

try {
  if (existsSync(stateFile))
    throw new Error(
      `Localnet state already exists at ${stateFile}. See “Local chain” in README.md to recover or start an isolated fixture.`,
    )
  const core = external(
    "core-release.so",
    "5b4dacdae4af476d3c9d8aa6712883f559ba0e13705f9b244d96d1fd0dd56ce5",
  )
  const orao = external(
    "orao.so",
    "fe879afa2f899ad0fa2efbc876bccfea0529d89df4c1d46963292f9e05675330",
  )
  const payerFile = join(scratch, "payer.json")
  writeFileSync(payerFile, JSON.stringify([...payer.secretKey]))
  const validator = spawn(
    process.env.SOLANA_TEST_VALIDATOR ?? "solana-test-validator",
    [
      "--quiet",
      ...["--bind-address", "127.0.0.1", "--ledger", join(scratch, "ledger")],
      ...["--rpc-port", String(port), "--faucet-port", String(port + 2)],
      ...["--gossip-port", String(port + 3), "--dynamic-port-range", `${port + 4}-${port + 54}`],
      ...["--mint", payer.publicKey.toBase58()],
      ...[
        "--upgradeable-program",
        inventoryProgram.toBase58(),
        program("inventory_draw"),
        payerFile,
      ],
      ...["--upgradeable-program", marketProgram.toBase58(), program("marketplace"), payerFile],
      ...["--upgradeable-program", paymentsProgram.toBase58(), program("payments"), payerFile],
      ...["--bpf-program", oraoProgram.toBase58(), orao],
      ...["--bpf-program", coreProgram.toBase58(), core],
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  )
  validator.once("error", (error) => {
    console.error(error)
    stop(1)
  })
  children.push(validator)
  validator.once("exit", (code) => {
    if (!stopping) {
      console.error(`solana-test-validator exited (${code})`)
      stop(1)
    }
  })
  // Programs loaded at genesis become callable a few slots in.
  await until("the validator", async () => (await connection.getSlot("confirmed")) >= 8)
  console.log(`Validator ready at ${rpc}`)

  await send(
    payer,
    ...[wallets.seller, wallets.buyer].map((k) =>
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: k.publicKey,
        lamports: 20_000_000_000,
      }),
    ),
    // A wallet that receives a few thousand lamports of fees must already be rent exempt.
    SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: treasury,
      lamports: 2_000_000,
    }),
    SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: paymentTreasury,
      lamports: 2_000_000,
    }),
  )
  await send(
    payer,
    await initializePaidInstruction(connection, payer.publicKey, payer.publicKey, paymentTreasury),
  )
  const network = Buffer.alloc(77)
  network.writeBigUInt64LE(300_000n)
  payer.publicKey.toBuffer().copy(network, 8)
  network.writeUInt32LE(1, 40)
  oracle.publicKey.toBuffer().copy(network, 44)
  await send(
    payer,
    oracleInstruction(
      "init_network",
      [
        meta(payer.publicKey, true, true),
        meta(oracleNetwork, true),
        meta(treasury),
        meta(SystemProgram.programId),
      ],
      network,
    ),
  )
  await send(payer, await initializeInventory(connection, payer.publicKey))
  for (let first = 1; first <= inventorySize; first += 5)
    await send(
      payer,
      ...(await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          seedInstruction(
            connection,
            payer.publicKey,
            first + i,
            asset(first + i).name,
            digest(
              readFileSync(
                resolve("public/inventory", String(first + i).padStart(2, "0") + ".json"),
              ),
            ),
          ),
        ),
      )),
    )
  console.log(`Seeded ${inventorySize} coins into pool ${poolAddress.toBase58()}`)

  const market = marketplace(connection, marketProgram)
  await send(
    payer,
    await market.initialize(payer.publicKey, {
      admin: payer.publicKey,
      treasury,
      feeBps: 250,
      paused: false,
      paymentMints: [],
    }),
  )

  // The indexer starts before the draws, so the suite and the page see them arrive like any later change.
  const indexerProcess = spawn("bun", ["indexer/main.ts"], {
    cwd: contracts,
    env: {
      ...process.env,
      INDEXER_RPC_URL: rpc,
      INDEXER_GENESIS: await connection.getGenesisHash(),
      INDEXER_START_SLOT: "1",
      INDEXER_DB: join(scratch, "index.sqlite"),
      INDEXER_PORT: String(indexerPort),
    },
    stdio: ["ignore", "ignore", "inherit"],
  })
  indexerProcess.once("error", (error) => {
    console.error(error)
    stop(1)
  })
  children.push(indexerProcess)
  indexerProcess.once("exit", (code) => {
    if (!stopping) {
      console.error(`The indexer exited (${code})`)
      stop(1)
    }
  })
  await until("the indexer", async (signal) => (await fetch(indexer + "/health", { signal })).ok)
  console.log(`Indexer ready at ${indexer}`)

  const held: Record<keyof typeof wallets, number[]> = { seller: [], buyer: [] }
  for (const name of ["seller", "buyer"] as const)
    for (let i = 0; i < DRAWS[name]; i++)
      held[name].push(await draw(wallets[name], name === "buyer"))

  mkdirSync(dirname(stateFile), { recursive: true })
  const ready = stateFile + "." + process.pid
  writeFileSync(
    ready,
    JSON.stringify(
      {
        rpc,
        indexer,
        pid: process.pid,
        genesisHash: await connection.getGenesisHash(),
        inventoryProgram: inventoryProgram.toBase58(),
        marketProgram: marketProgram.toBase58(),
        pool: poolAddress.toBase58(),
        collection: collectionAddress.toBase58(),
        treasury: treasury.toBase58(),
        paymentTreasury: paymentTreasury.toBase58(),
        // The market's admin on this throwaway chain, so tests can change the fee and pause trading.
        admin: [...payer.secretKey],
        feeBps: 250,
        wallets: Object.fromEntries(
          Object.entries(wallets).map(([name, key]) => [
            name,
            {
              address: key.publicKey.toBase58(),
              secretKey: [...key.secretKey],
              serials: held[name as keyof typeof wallets],
              assets: held[name as keyof typeof wallets].map((s) => assetAddress(s).toBase58()),
            },
          ]),
        ),
      },
      null,
      2,
    ),
    { mode: 0o600 },
  )
  try {
    linkSync(ready, stateFile)
    ownsState = true
  } finally {
    rmSync(ready, { force: true })
  }
  if (lastTicket) {
    // The final-ticket browser suite releases the local oracle only after reconnecting.
    process.once("SIGUSR1", () => {
      void (async () => {
        const pool = await readPool(connection)
        const address = pool?.queue[pool.settled]
        const receipt = address && (await readReceipt(connection, address))
        if (!receipt || pool?.queue.length !== inventorySize)
          throw new Error("Expected the last reserved ticket")
        await fulfill(receipt.buyer, Uint8Array.from(receipt.seed), receipt.randomness)
      })().catch((error) => {
        console.error(error)
        stop(1)
      })
    })
  }
  console.log(
    [
      `Seller ${wallets.seller.publicKey.toBase58()} holds #${held.seller.join(", #")}`,
      `Buyer  ${wallets.buyer.publicKey.toBase58()} holds #${held.buyer.join(", #")}`,
      `State written to ${stateFile}`,
      "",
      "Run the site against it:",
      `  CLOUDFLARE_INCLUDE_PROCESS_ENV=true INDEXER_URL=${indexer} MARKETPLACE_ENABLED=true \\`,
      `  MARKETPLACE_PROGRAM_ID=${marketProgram.toBase58()} INVENTORY_RPC_URLS=${rpc} VITE_SOLANA_RPC=${rpc} bun run dev`,
      "",
      "Ctrl-C stops the validator and the indexer.",
    ].join("\n"),
  )
} catch (error) {
  console.error(error)
  stop(1)
}
