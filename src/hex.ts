/** Request IDs travel as hex: 16 bytes, 32 lowercase digits. */
export const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
export function fromHex(hex?: string) {
  if (!/^[0-9a-f]{32}$/.test(hex ?? "")) throw new RangeError("A request ID is 16 bytes of hex")
  return Uint8Array.from(hex!.match(/../g)!, (byte) => parseInt(byte, 16))
}
