export type Engine = "chromium" | "webkit"
export type PageFailure = {
  engine: Engine
  screen: string
  step: string
  kind: "display" | "http" | "console.error" | "pageerror"
  /** Host and path of the request or script, without the parts that change with each build or coin. */
  target: string
  message: string
  /** Decided without a comparison: the release goes back whatever the previous version showed. */
  mustRestore: boolean
  /** How many of the checks of the previous version showed it. */
  seen?: number
}

export function redactDiagnostic(message: string) {
  return message
    .replace(
      /(?<![\w+./-])(["'`]?)((?:[a-z][a-z\d+.-]*:\/\/|(?:about|blob|data|mailto|urn):|(?:[\w.~-]*\/)+|www\.)[^\s<>]+)/gi,
      (whole, quote: string, url: string) => {
        const clean = url.split(/[?#]/, 1)[0]
        return quote + clean + (clean !== url && quote && whole.endsWith(quote) ? quote : "")
      },
    )
    .slice(0, 1000)
}

const uuid = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/gi
const coinNumber = /(\/(?:coins|inventory(?:\/v3)?)\/)\d+/g
const buildHash = /(\/_next\/static\/[^\s"'()]*?[/.-])[\w-]{8}(?=\.(?:js|css|m4a)\b)/g
const stable = (text: string) =>
  text.replace(uuid, "[id]").replace(coinNumber, "$1[n]").replace(buildHash, "$1[hash]")

function parse(url: string) {
  try {
    return new URL(url)
  } catch {
    return undefined
  }
}

/** Cloudflare adds these requests to the site's own pages. No version of the site controls them. */
export function isOwnEdgePath(url: string, base: string) {
  const target = parse(url)
  return target?.origin === base && target.pathname.startsWith("/cdn-cgi/")
}

/** Purchases, signatures, sign-in and intake all use the site's API or Privy. */
function isCritical(url: URL, base: string) {
  return (
    (url.origin === base && url.pathname.startsWith("/api/")) ||
    /(?:^|\.)privy\.(?:io|systems)$/.test(url.hostname)
  )
}

const passive = /\.(?:avif|gif|ico|jpe?g|m4a|mp3|mp4|otf|png|svg|ttf|webm|webp|woff2?)$/i

type Place = Pick<PageFailure, "engine" | "screen" | "step">

export function httpFailure(
  place: Place,
  base: string,
  request: { url: string; status: number; resource: string },
): PageFailure {
  const url = new URL(request.url)
  return {
    ...place,
    kind: "http",
    target: stable(url.host + url.pathname),
    message: `HTTP ${request.status}`,
    mustRestore: !["image", "font", "media"].includes(request.resource) || isCritical(url, base),
  }
}

export function scriptFailure(
  place: Place,
  base: string,
  error: { type: "console.error" | "pageerror"; message: string; url: string },
): PageFailure {
  const source = parse(error.url)
  const mentioned = [
    source,
    ...(error.message.match(/https?:\/\/[^\s"'`<>()]+/g) ?? []).map(parse),
    ...(/\/api\//.test(error.message) ? [parse(base + "/api/")] : []),
  ]
  // A request that failed without a response appears only here.
  const load = /^Failed to load resource|cannot load|Failed to fetch|Load failed/i.test(
    error.message,
  )
  return {
    ...place,
    kind: error.type,
    target: source ? stable(source.host + source.pathname) : "",
    message: stable(redactDiagnostic(error.message)),
    mustRestore:
      mentioned.some((url) => url && isCritical(url, base)) ||
      (load && !(source && passive.test(source.pathname))),
  }
}

export const displayFailure = (place: Place, message: string): PageFailure => ({
  ...place,
  kind: "display",
  target: "",
  message: stable(redactDiagnostic(message)),
  mustRestore: true,
})

const failureKey = ({ engine, screen, step, kind, target, message }: PageFailure) =>
  JSON.stringify([engine, screen, step, kind, target, message])

/** Joins the failures of repeated checks and counts the checks that showed each one. */
export function mergeFailures(runs: PageFailure[][]) {
  const merged = new Map<string, PageFailure>()
  for (const run of runs)
    for (const [key, failure] of new Map(run.map((entry) => [failureKey(entry), entry])))
      merged.set(key, { ...failure, seen: (merged.get(key)?.seen ?? 0) + 1 })
  return [...merged.values()]
}

/** Separates what the previous version already showed from what must undo the release. */
export function judgeFailures(failures: PageFailure[], baseline: PageFailure[]) {
  const before = new Map(baseline.map((entry) => [failureKey(entry), entry]))
  const existing: PageFailure[] = []
  const blocking: PageFailure[] = []
  for (const failure of mergeFailures([failures])) {
    const same = before.get(failureKey(failure))
    if (failure.mustRestore || !same) blocking.push(failure)
    else existing.push({ ...failure, seen: same.seen })
  }
  return { existing, blocking }
}

export const failureText = ({ engine, screen, step, kind, target, message }: PageFailure) =>
  [engine, screen, step, kind, target, message].filter(Boolean).join(" ").slice(0, 300)

export const failuresText = (failures: PageFailure[]) => failures.map(failureText).join(" / ")
