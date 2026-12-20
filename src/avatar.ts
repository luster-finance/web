// LUS-133 design mock: the account avatar is a standard Jazzicon (@metamask/jazzicon) drawn from the wallet address.
import jazzicon from "@metamask/jazzicon"

/** White ring between the icon and the 1px outline, in CSS px. `.account-avatar` pads by the same amount. */
export const avatarRing = 2

// MetaMask's seed for non-EVM addresses (generateSeedNonEthereum in @metamask/design-system-shared):
// the UTF-8 bytes of the NFKC, lower-cased address, fed to Mersenne Twister's init_by_array.
// The same Solana account therefore gets the same icon here as in MetaMask.
export const jazziconSeed = (address: string) =>
  Array.from(new TextEncoder().encode(address.normalize("NFKC").toLowerCase()))

/** Jazzicon for `address`, sized to sit inside a `size`px `.account-avatar` circle. Needs `document`. */
export const avatarIcon = (address: string, size: number) =>
  jazzicon(size - avatarRing * 2, jazziconSeed(address))
