// A fixed pool that accepts one draw, for the quote tests and the built Worker.
import { BN, Program } from "@anchor-lang/core"
import { Connection, Keypair, SYSVAR_CLOCK_PUBKEY, PublicKey } from "@solana/web3.js"

import { ecvrfConfigAddress, gachaProgram, poolAddress } from "../src/contracts/idl/sdk/gacha.mts"
import gachaIdl from "../src/contracts/idl/sdk/idl/gacha.json" with { type: "json" }
import paymentsIdl from "../src/contracts/idl/sdk/idl/payments.json" with { type: "json" }
import {
  paidConfigAddress,
  programId as paymentsProgram,
} from "../src/contracts/idl/sdk/payments.mts"

const offline = { connection: new Connection("http://127.0.0.1:1") }
const gacha = new Program(gachaIdl, offline).coder.accounts
const payments = new Program(paymentsIdl, offline).coder.accounts
/** The accounts a quote reads, by address, as Solana RPC returns them. */
export async function drawAccounts(
  quoteSigner: PublicKey,
  unixTime = Math.floor(Date.now() / 1000),
) {
  const key = Keypair.generate().publicKey
  const account = async (owner: PublicKey, data: Promise<Buffer>) => ({
    owner: owner.toBase58(),
    data: [(await data).toString("base64"), "base64"],
    executable: false,
    lamports: 1,
    rentEpoch: 0,
    space: 0,
  })
  const clock = Buffer.alloc(40)
  clock.writeBigInt64LE(BigInt(unixTime), 32)
  return new Map([
    [
      SYSVAR_CLOCK_PUBKEY.toBase58(),
      await account(
        new PublicKey("Sysvar1111111111111111111111111111111111111"),
        Promise.resolve(clock),
      ),
    ],
    [
      paidConfigAddress.toBase58(),
      await account(
        paymentsProgram,
        payments.encode("paidConfig", { admin: key, quoteSigner, treasury: key }),
      ),
    ],
    [
      ecvrfConfigAddress(poolAddress).toBase58(),
      await account(
        gachaProgram,
        gacha.encode("ecvrfConfig", {
          deployment: Array(32).fill(1),
          publicKey: Array(32).fill(2),
        }),
      ),
    ],
    [
      poolAddress.toBase58(),
      await account(
        gachaProgram,
        gacha.encode("pool", {
          admin: key,
          seeded: 100,
          settled: 0,
          root: Array(32).fill(3),
          available: new BN(7),
          queue: [],
        }),
      ),
    ],
  ])
}
