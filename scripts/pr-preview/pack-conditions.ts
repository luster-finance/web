import type { Events } from "../../src/v3/types"

export const packConditions = {
  "pack-refund-reads": { label: "返金中に取得不能と古い応答が交互に届く" },
  "pack-load-pending": { label: "開封コードが届かない・結果を待つ", stall: true, wait: Infinity },
  "pack-load-ready": { label: "開封コードが届かない・結果は確定済み", stall: true, wait: 0 },
  "pack-load-arrives": {
    label: "開封コードが届かない・待機中に結果が届く",
    stall: true,
    wait: 12_000,
  },
  "pack-index-first": { label: "最近の抽選に本人の結果が先着する", stall: true, wait: 12_000 },
} as const

export const packCondition = (name: string | null) =>
  name !== null && Object.hasOwn(packConditions, name)
    ? packConditions[name as keyof typeof packConditions]
    : undefined

export const indexedPack = {
  serial: 71,
  signature: "preview-buyer-settlement",
  request: "preview-buyer-request",
  slot: 531_963_436,
}

/** This page's index has already settled the buyer's coin before the purchase service reads it. */
export function packIndex(): Pick<Events, "items" | "pages"> {
  const { serial, signature, request, slot } = indexedPack
  return {
    pages: 1,
    items: [
      { kind: "settle", ok: true, serials: [serial], signature, slot: slot + 2, blockTime: null },
      {
        kind: "settle",
        ok: true,
        serials: [62],
        signature: "preview-later-pull",
        slot: slot + 1,
        blockTime: null,
      },
      { kind: "request", ok: true, serials: [], signature: request, slot, blockTime: null },
      {
        kind: "settle",
        ok: true,
        serials: [15],
        signature: "preview-earlier-pull",
        slot: slot - 1,
        blockTime: null,
      },
    ],
  }
}
