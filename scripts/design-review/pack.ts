import bs58 from "bs58"

import { asset } from "../../src/inventory/v3"
import { fixtureWallet, sample } from "./data"

const examples = {
  "pack-grail": 55,
  "pack-rare": 15,
  "pack-scarce": 10,
  "pack-common": 35,
  "pack-slow": 55,
  "pack-failure": 55,
  "pack-unknown": 55,
  "pack-measure": 55,
  "opening-alt": 62,
} as const

let next = 0
export const packStates = [
  ["Grail", "/?review=pack-grail&lang=en"],
  ["Rare", "/?review=pack-rare&lang=en"],
  ["Scarce", "/?review=pack-scarce&lang=en"],
  ["Common", "/?review=pack-common&lang=en"],
  ["Slow result", "/?review=pack-slow&lang=en"],
  ["Failed draw", "/?review=pack-failure&lang=en"],
  ["Unconfirmed draw", "/?review=pack-unknown&lang=en"],
  ["実機のフレーム計測", "/?review=pack-measure&lang=ja"],
] as const

export function previewDraw(params: URLSearchParams) {
  const state = params.get("review") ?? ""
  if (!Object.hasOwn(examples, state))
    return {
      id: sample.receipt,
      resume: null,
      legacy: true,
      result: new Promise<typeof sample>((resolve) => {
        window.setTimeout(() => resolve(sample), state === "result" ? 0 : 1000)
      }),
    }
  const serial = examples[state as keyof typeof examples]
  const sequence = ++next
  const address = (kind: number) => {
    const bytes = new Uint8Array(32).fill(kind)
    bytes[29] = serial
    bytes[30] = sequence >>> 8
    bytes[31] = sequence
    return bs58.encode(bytes)
  }
  const id = address(21)
  const unknown = state === "pack-unknown"
  const failed = state === "pack-failure"
  const delay =
    unknown || failed || state === "pack-slow" ? 4500 : state === "pack-measure" ? 60_000 : 1000
  const winner = {
    serial,
    name: asset(serial).name,
    asset: address(22),
    receipt: id,
    randomness: address(23),
    owner: fixtureWallet,
    replayed: serial,
    sequence,
    settleSig: null,
    poolBefore: 100,
    ownerOk: true,
    replayOk: true,
    indexed: { slot: 12345 },
  }
  return {
    id,
    resume: unknown ? () => Promise.resolve(winner) : null,
    legacy: false,
    result: new Promise<typeof winner | null>((resolve) => {
      window.setTimeout(() => resolve(unknown || failed ? null : winner), delay)
    }),
  }
}
