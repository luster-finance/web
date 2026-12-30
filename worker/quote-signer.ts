import { ed25519 } from "@noble/curves/ed25519"
import bs58 from "bs58"

import type { GachaEnv } from "./env"

export class BadRequest extends Error {
  constructor(message: string) {
    super(message)
    this.name = "BadRequest"
  }
}

// QUOTE_SIGNING_KEY: a Solana secret key, base58 (64 bytes) or the JSON byte array solana-keygen writes.
export function signerFrom(env: Pick<GachaEnv, "QUOTE_SIGNING_KEY">) {
  const raw = env.QUOTE_SIGNING_KEY?.trim()
  if (!raw) throw new Error("QUOTE_SIGNING_KEY is not set, so quotes cannot be signed.")
  let secret
  try {
    secret = raw.startsWith("[") ? Uint8Array.from(JSON.parse(raw)) : bs58.decode(raw)
  } catch {
    secret = null
  }
  if (secret?.length !== 64)
    throw new Error("QUOTE_SIGNING_KEY must be a 64-byte Solana secret key.")
  const seed = secret.slice(0, 32)
  const publicKey = ed25519.getPublicKey(seed)
  if (bs58.encode(publicKey) !== bs58.encode(secret.slice(32)))
    throw new Error("The public half of QUOTE_SIGNING_KEY does not match its secret key.")
  return {
    publicKey: bs58.encode(publicKey),
    sign: (message: Uint8Array) => ed25519.sign(message, seed),
  }
}

export const isKey = (value: unknown): value is string => {
  try {
    return typeof value === "string" && bs58.decode(value).length === 32
  } catch {
    return false
  }
}
export const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
