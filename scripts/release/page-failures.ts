export type Engine = "chromium" | "webkit"
export type PageFailure = {
  engine: Engine
  screen: string
  step: string
  kind: "display" | "http" | "console.error" | "pageerror"
  /** Host and path of the request or script, without the parts that change with each build or coin. */
  target: string
  path?: string
  message: string
  /** Decided without a comparison: the release goes back whatever the previous version showed. */
  mustRestore: boolean
  /** The most times that one check showed it. */
  count?: number
  /** The count of the previous version. */
  before?: number
  /** How many of the checks of the previous version showed it. */
  seen?: number
}

export function redactDiagnostic(message: string) {
  return message
    .replace(
      /(?<![\w+./-])(["'`]?)((?:[a-z][a-z\d+.-]*:\/\/|(?:about|blob|data|mailto|urn):|(?:[\w.~-]*\/)+|www\.)[^\s<>]+)/gi,
      (whole, quote: string, url: string) => {
        const clean = url.split(/[?#]/, 1)[0].replace(/^(https?:\/\/)[^/]*@/i, "$1")
        const closing = quote && whole.endsWith(quote) && !clean.endsWith(quote) ? quote : ""
        return quote + clean + closing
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
    path: url.pathname.startsWith("/_next/static/") ? url.pathname : undefined,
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

/** Joins equal failures. Counts them in each check, keeps the highest count, and counts the checks. */
export function mergeFailures(runs: PageFailure[][]) {
  const merged = new Map<string, PageFailure>()
  for (const run of runs) {
    const counts = new Map<string, number>()
    for (const failure of run) {
      const key = failureKey(failure)
      const count = (counts.get(key) ?? 0) + 1
      counts.set(key, count)
      const known = merged.get(key)
      merged.set(key, {
        ...failure,
        count: Math.max(known?.count ?? 0, count),
        seen: (known?.seen ?? 0) + (count === 1 ? 1 : 0),
      })
    }
  }
  return [...merged.values()]
}

/** Separates what the previous version already showed from what must undo the release. */
export function judgeFailures(failures: PageFailure[], baseline: PageFailure[]) {
  const before = new Map(baseline.map((entry) => [failureKey(entry), entry]))
  const existing: PageFailure[] = []
  const blocking: PageFailure[] = []
  for (const failure of mergeFailures([failures])) {
    const same = before.get(failureKey(failure))
    const compared = { ...failure, before: same?.count ?? 0, seen: same?.seen ?? 0 }
    // One broken image and a page of broken images share a key, so more of the same is new.
    if (failure.mustRestore || compared.count! > compared.before) blocking.push(compared)
    else existing.push(compared)
  }
  return { existing, blocking }
}

const countText = ({ count, before }: PageFailure) =>
  count === undefined ? "" : before === undefined ? `${count}件` : `${count}件(前の版${before}件)`

export const failureText = (failure: PageFailure) => {
  const { engine, screen, step, kind, target, path, message } = failure
  const text = [engine, screen, step, kind, path ?? target, message]
    .filter(Boolean)
    .join(" ")
    .slice(0, 300)
  return [text, countText(failure)].filter(Boolean).join(" ")
}

export const failuresText = (failures: PageFailure[]) => failures.map(failureText).join(" / ")
