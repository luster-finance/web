import { displayYen } from "../i18n/browser"
// What a coin is "worth" on the pages outside the machine panel. Reading the D1 index, that is the labelled demo
// value in yen. Once the indexer has published the pool's machine, it is the value the machine declares, in the
// machine's currency, or nothing when it declares none.
import type { Machine } from "../inventory/types"
import { h } from "../ui"
import { currencyOf, formatValue } from "./machine-odds.ts"
import { prizeOf } from "./prizes.ts"

let declared: Map<number, string | null> | null = null

const changes = new EventTarget()
export function onPublishedValues(listener: () => void) {
  changes.addEventListener("change", listener)
  return () => changes.removeEventListener("change", listener)
}

export function setMachine(machine: Machine) {
  const currency = currencyOf(machine)
  declared = new Map(
    machine.prizes.flatMap((prize) =>
      prize.serial === null
        ? []
        : [
            [
              prize.serial,
              currency && prize.declared != null
                ? formatValue(Number(prize.declared), currency)
                : null,
            ] as const,
          ],
    ),
  )
  changes.dispatchEvent(new Event("change"))
}
/** "¥360" (demo), "0.25 SOL" (declared) or null when the machine declares no value for this coin. */
export const publishedValue = (serial: number) => declared?.get(serial) ?? null
export const valueText = (serial: number) => {
  if (declared) return declared.get(serial) ?? null
  const amount = prizeOf(serial).valueJpy
  return h("span", { dataset: { jpy: String(amount), compact: "" } }, displayYen(amount, true))
}
/** The words that go next to a value. */
export const valueNote = () => (declared ? "gacha value" : "gacha value, demo")
export const NOT_SET = "Not set"
