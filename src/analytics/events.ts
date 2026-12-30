export const productionFrame = "https://luster-ga4-frame.yamadaasuma.workers.dev"
export const screens = { market: "/", profile: "/profile", trade_demo: "/trade-demo" } as const
export type Screen = keyof typeof screens
const operations = ["draw", "paid_draw", "buy", "list", "reprice", "offer", "accept"] as const
const cancellations = ["cancel", "delist"] as const
const modes = ["demo", "on_chain"] as const
const all = [...operations, ...cancellations] as const
export type Operation = (typeof all)[number]
export type Mode = (typeof modes)[number]

const contract = {
  page_view: { screen_name: Object.keys(screens) as Screen[] },
  coin_detail_open: {},
  login_start: {},
  login: {},
  operation_start: { operation: all, transaction_mode: modes },
  operation_complete: { operation: operations, transaction_mode: modes },
  operation_cancel: { operation: cancellations, transaction_mode: ["on_chain"] },
} as const
export type EventName = keyof typeof contract
export type Params<N extends EventName> = {
  [K in keyof (typeof contract)[N]]: (typeof contract)[N][K] extends readonly (infer V)[]
    ? V
    : never
}

export function validId(id: unknown): id is string {
  return typeof id === "string" && /^G-[A-Z0-9]{10}$/.test(id) && id.length === 12
}

/** Only the production host measures. Local servers and previews share its settings. */
export function measurement(
  host: string | null,
  env: { GA4_MEASUREMENT_ID?: unknown; GA4_FRAME_ORIGIN?: unknown },
) {
  return host === "testnet.luster.finance" &&
    env.GA4_FRAME_ORIGIN === productionFrame &&
    validId(env.GA4_MEASUREMENT_ID)
    ? { id: env.GA4_MEASUREMENT_ID, frame: productionFrame }
    : { id: "", frame: "" }
}

export function payload(name: string, raw: Record<string, unknown>): Record<string, string> | null {
  if (!Object.hasOwn(contract, name)) return null
  const clean: Record<string, string> = {}
  for (const [key, values] of Object.entries(contract[name as EventName])) {
    const value = raw[key]
    if (typeof value !== "string" || !(values as readonly string[]).includes(value)) return null
    clean[key] = value
  }
  if (clean.transaction_mode === "demo" && !["buy", "list"].includes(clean.operation)) return null
  return clean
}

// Only a configured HTTPS origin on a separate cookie site can host the Google tag.
export function isolatedOrigin(value: unknown): string | null {
  if (typeof value !== "string" || !value.startsWith("https://")) return null
  try {
    const url = new URL(value)
    if (
      url.origin !== value ||
      url.hostname.endsWith(".") ||
      url.hostname === "luster.finance" ||
      url.hostname.endsWith(".luster.finance")
    )
      return null
    return url.origin
  } catch {
    return null
  }
}
