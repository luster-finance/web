type RpcUrls = string | readonly string[]

export function rpcCandidates(urls: RpcUrls) {
  return [urls]
    .flat()
    .flatMap((entry) => String(entry).split(","))
    .map((entry) => entry.trim())
    .filter(Boolean)
}

export const isQuickNode = (hostname: string) =>
  hostname.replace(/\.$/, "").endsWith(".quiknode.pro")

export const quickNodeToken = (path: string) => /^\/([^/]+)\/?$/.exec(path)?.[1]

function compatibleEndpoint(value: string) {
  const parts = /^https:\/\/[^/?#@\\\s\p{Cc}]+(\/[^?#\\\s\p{Cc}]*)?$/iu.exec(value)
  if (!parts) return false
  const endpoint = URL.parse(value)
  if (!endpoint || endpoint.pathname !== (parts[1] ?? "/")) return false
  if (!isQuickNode(endpoint.hostname) || endpoint.pathname === "/") return true

  const token = quickNodeToken(endpoint.pathname)
  if (endpoint.port || !token) return false
  try {
    return /^[!-~]+$/.test(decodeURIComponent(token))
  } catch {
    return false
  }
}

export function rpcConfigCompatibility(urls: RpcUrls | undefined): "はい" | "いいえ" | "未評価" {
  if (urls === undefined) return "未評価"
  const candidates = rpcCandidates(urls)
  return candidates.length > 0 && candidates.every(compatibleEndpoint) ? "はい" : "いいえ"
}
