import type { Breadcrumb } from "@sentry/browser"

export const tunnel = "/api/client-errors"
export const chunkPath = /^\/_next\/static\/chunks\/[\w-]{8}\.js$/
export const releaseId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
export function record(value: unknown) {
  return isRecord(value) ? value : {}
}

function path(value: unknown, origin: string) {
  if (typeof value !== "string" || value.length > 2048) return
  try {
    const url = new URL(value, origin)
    if (url.origin === origin) return url.pathname
  } catch {
    /* Ignore browser pseudo-URLs. */
  }
}

const routes = new Set([
  "/",
  "/profile",
  "/trade-demo",
  "/api/gacha/status",
  "/api/gacha/quote",
  "/api/inventory",
  "/api/live/stream",
])
function route(value: unknown, origin: string) {
  const pathname = path(value, origin)
  if (pathname && pathname.replace(/\/$/, "") !== tunnel)
    return routes.has(pathname) ? pathname : "/other"
}
export function safeBreadcrumb(value: unknown, origin: string): Breadcrumb | null {
  const { category, data } = record(value)
  const fields = record(data)
  if (category === "ui.click") return { category }
  if (category === "navigation")
    return { category, data: { from: route(fields.from, origin), to: route(fields.to, origin) } }
  if (category !== "fetch" && category !== "xhr") return null
  const url = route(fields.url, origin)
  if (!url) return null
  const status_code =
    typeof fields.status_code === "number" &&
    Number.isInteger(fields.status_code) &&
    fields.status_code >= 100 &&
    fields.status_code <= 599
      ? fields.status_code
      : undefined
  const method = fields.method === "GET" || fields.method === "POST" ? fields.method : "OTHER"
  return { category, data: { url, method, status_code } }
}

function coordinate(value: unknown) {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= 10_000_000
    ? value
    : undefined
}
function safeFrame(value: unknown, origin: string) {
  const frame = record(value)
  const filename = path(frame.filename, origin)
  return {
    filename: filename && chunkPath.test(filename) ? filename : "[unknown]",
    lineno: coordinate(frame.lineno),
    colno: coordinate(frame.colno),
  }
}
const mechanisms = new Set([
  "react.error_boundary",
  "auto.browser.global_handlers.onerror",
  "auto.browser.global_handlers.onunhandledrejection",
])
const types = new Set([
  "BlockValueMismatch",
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "URIError",
  "EvalError",
  "DOMException",
  "UnhandledRejection",
])
const walletRefusals = [
  "wallet_malformed",
  "wallet_version",
  "wallet_fee_payer",
  "wallet_blockhash",
  "wallet_signers",
  "wallet_account_role",
  "wallet_instructions",
  "wallet_quote_order",
  "wallet_program",
  "wallet_compute_budget",
  "wallet_lighthouse",
  "wallet_priority_fee",
  "wallet_signature",
] as const
export type WalletRefusal = (typeof walletRefusals)[number]
const walletReasons: ReadonlySet<unknown> = new Set(walletRefusals)

export function safeEvent(value: unknown, origin: string) {
  const { event_id, release, exception, breadcrumbs } = record(value)
  if (
    typeof event_id !== "string" ||
    !/^[0-9a-f]{32}$/.test(event_id) ||
    typeof release !== "string" ||
    !releaseId.test(release)
  )
    return null
  const values = record(exception).values
  if (!Array.isArray(values) || !values.length) return null
  const error = record(values.at(-1))
  const frames = record(error.stacktrace).frames
  const mechanism = record(error.mechanism).type
  const kind = typeof mechanism === "string" && mechanisms.has(mechanism) ? mechanism : "generic"
  return {
    type: undefined,
    event_id,
    release,
    exception: {
      values: [
        {
          type: typeof error.type === "string" && types.has(error.type) ? error.type : "Error",
          ...(walletReasons.has(error.value) ? { value: error.value as WalletRefusal } : {}),
          mechanism: { type: kind },
          stacktrace: {
            frames: Array.isArray(frames) ? frames.slice(-16).map((f) => safeFrame(f, origin)) : [],
          },
        },
      ],
    },
    breadcrumbs: Array.isArray(breadcrumbs)
      ? breadcrumbs
          .slice(-128)
          .map((b) => safeBreadcrumb(b, origin))
          .filter((b) => b !== null)
          .slice(-30)
      : [],
  }
}
