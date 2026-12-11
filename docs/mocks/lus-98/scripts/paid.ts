// Shared helpers for paid calls: a spend gate and an append-only call log (no secrets are ever written).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"

import { $ } from "bun"

export const ROOT = "docs/mocks/lus-98"
export const WORK = `${ROOT}/.work`
export const LOG = `${ROOT}/calls.jsonl`
mkdirSync(WORK, { recursive: true })

// Prices from the official pages, checked 2026-12-12.
// Veo (video only, per second of output): https://cloud.google.com/model-garden/pricing#veo
// Gemini 3 Pro Image: https://ai.google.dev/gemini-api/docs/pricing#gemini-3-pro-image
export const PRICE = {
  "veo-3.1-fast-generate-001": { "720p": 0.08, "1080p": 0.1 },
  "veo-3.1-generate-001": { "720p": 0.2, "1080p": 0.2, "4k": 0.4 },
  "gemini-3-pro-image": { output2K: 0.134, inputImage: 0.0011 },
} as const
export const BUDGET_USD = 20

type Call = { billed: boolean; usd: number }
export function spent(): number {
  if (!existsSync(LOG)) return 0
  const calls = readFileSync(LOG, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Call)
  return calls.filter((c) => c.billed).reduce((a, c) => a + c.usd, 0)
}

// Refuses unless CONFIRM_PAID=1, and refuses when the call would take the total over the budget.
export function gate(what: string, usd: number) {
  const total = spent()
  console.log(`${what}: expected USD ${usd.toFixed(3)}; billed so far USD ${total.toFixed(3)}`)
  if (total + usd > BUDGET_USD) throw new Error(`would exceed the USD ${BUDGET_USD} budget`)
  if (process.env.CONFIRM_PAID !== "1") throw new Error("paid call blocked: set CONFIRM_PAID=1")
}

export function log(entry: Record<string, unknown>) {
  appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n")
}

export async function gcloudToken(): Promise<string> {
  return (await $`gcloud auth print-access-token`.quiet().text()).trim()
}
