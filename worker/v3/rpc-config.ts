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

export function isSupportedRpcEndpoint(value: string, endpoint: URL) {
  const parts = /^https:\/\/[^/?#@\\\s\p{Cc}]+(\/[^?#\\\s\p{Cc}]*)?$/iu.exec(value)
  if (!parts || endpoint.pathname !== (parts[1] ?? "/")) return false
  if (!isQuickNode(endpoint.hostname) || endpoint.pathname === "/") return true

  const token = quickNodeToken(endpoint.pathname)
  if (endpoint.port || !token) return false
  try {
    return /^[!-~]+$/.test(decodeURIComponent(token))
  } catch {
    return false
  }
}
