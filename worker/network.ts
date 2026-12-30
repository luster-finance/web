/** One IPv6 client usually holds a whole /64, so those addresses share one count. */
export function networkOf(ip: string) {
  if (!ip.includes(":")) return ip
  const [head, tail] = ip.split("::").map((part) => part.split(":").filter(Boolean))
  const zeros = tail ? Array(8 - head.length - tail.length).fill("0") : []
  return [...head, ...zeros, ...(tail ?? [])].slice(0, 4).join(":")
}
