import { message } from "./messages"
import { fiat } from "./preferences"
import type { Display } from "./server"

export function labels(d: Display) {
  return {
    copy: (s: string) => <span data-copy={s}>{message(s, d.locale)}</span>,
    attrs: (values: Record<string, string>) => ({
      ...Object.fromEntries(Object.entries(values).map(([k, s]) => [k, message(s, d.locale)])),
      "data-i-attr": JSON.stringify(values),
    }),
    price: (n: number, compact = false) => (
      <span data-jpy={n} data-compact={compact ? "" : undefined}>
        {fiat(n, "JPY", d, d.rates, compact)}
      </span>
    ),
  }
}
