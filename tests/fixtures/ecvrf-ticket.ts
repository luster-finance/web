import { Buffer } from "buffer"

import { PublicKey } from "@solana/web3.js"

import proof from "./ecvrf-localnet-proof.json"

const program = new PublicKey(proof.admission.program)

// Same ticket address as contracts #22 client/gacha.mts:109. The browser uses that SDK.
export function fixtureTicket(pool: PublicKey, buyer: PublicKey, nonce: Uint8Array) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("ticket"), pool.toBytes(), buyer.toBytes(), nonce],
    program,
  )[0]
}
