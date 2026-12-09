// Client for contracts' draw_paid (LUS-35). PROVISIONAL: the account list and IDL arrive once the program is on
// Devnet; until then only the parts contracts has fixed are encoded here (instruction name and arguments, the
// "paid-receipt" seed, an Ed25519 verify instruction right before draw_paid).
import { Ed25519Program, PublicKey, SystemProgram, SYSVAR_INSTRUCTIONS_PUBKEY, TransactionInstruction } from '@solana/web3.js'
import { sha256 } from '@noble/hashes/sha2'
import { Buffer } from 'buffer'

const discriminator = name => sha256(new TextEncoder().encode('global:' + name)).slice(0, 8)
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b }

export const ASSOCIATED_TOKEN_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsjqW5xWH25efTNsLJA8knL')
export const associatedTokenAddress = (owner, mint, tokenProgram) => PublicKey.findProgramAddressSync(
  [owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()], ASSOCIATED_TOKEN_PROGRAM)[0]

export function paidReceiptAddress(programId, buyer, requestId) {
  return PublicKey.findProgramAddressSync([Buffer.from('paid-receipt'), buyer.toBuffer(), requestId], programId)[0]
}

// The signed quote, verified by the Ed25519 program in the same transaction (instruction index 0xffff = this one).
export const quoteVerifyInstruction = ({ signer, quoteBytes, signature }) =>
  Ed25519Program.createInstructionWithPublicKey({ publicKey: new PublicKey(signer).toBytes(), message: quoteBytes, signature })

// draw_paid(request_id: [u8; 16], quote: bytes).
export function drawPaidInstruction({ programId, buyer, requestId, quoteBytes, keys }) {
  const data = Buffer.concat([Buffer.from(discriminator('draw_paid')), Buffer.from(requestId), u32(quoteBytes.length), Buffer.from(quoteBytes)])
  return new TransactionInstruction({
    programId: new PublicKey(programId),
    keys: keys ?? [
      { pubkey: buyer, isSigner: true, isWritable: true },
      { pubkey: paidReceiptAddress(new PublicKey(programId), buyer, requestId), isSigner: false, isWritable: true },
      { pubkey: SYSVAR_INSTRUCTIONS_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  })
}
