import { coins, coinOf } from './catalog.js'

// Pure rules for the Demo V2 draw (one Metaplex Core NFT per request). Unit tested in tests/nft.test.js.
export const NFT_TOTAL = 32
export const nftLabel = serial => '#' + String(serial).padStart(2, '0')

export const toHex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
export function fromHex(hex) {
  if (!/^[0-9a-f]{32}$/.test(hex ?? '')) throw new RangeError('A request ID is 16 bytes of hex')
  return Uint8Array.from(hex.match(/../g), byte => parseInt(byte, 16))
}

// One intent per press of the draw button. Its request ID survives reloads, rejections and failed sends,
// so a retry of the same intent can never create a second NFT: the receipt PDA is keyed by it.
export function ensureIntent(store, random, now = Date.now()) {
  if (store.intent) return store.intent
  store.intent = { requestId: toHex(random(new Uint8Array(16))), at: now }
  return store.intent
}

// Inventory account: 8-byte Anchor discriminator, then `available` as a u32 bitmask (bit i = serial i + 1).
export function availableSerials(available) {
  const serials = []
  for (let i = 0; i < NFT_TOTAL; i++) if ((available >>> i) & 1) serials.push(i + 1)
  return serials
}

export function summarizeNft(inventory, availableMask) {
  const left = new Set(availableSerials(availableMask))
  return {
    remaining: inventory.remaining,
    total: inventory.total,
    soldOut: inventory.remaining === 0,
    lineup: coins.map(coin => {
      let remaining = 0
      for (let n = coin.first; n <= coin.last; n++) if (left.has(n)) remaining++
      return { coin, total: coin.last - coin.first + 1, remaining }
    }),
    available: left,
  }
}

// Checks what readDraw returned against what this page asked for, beyond the checks readDraw already makes.
export function checkDraw(drawn, { recipient, asset, view }) {
  const problems = []
  if (drawn.recipient !== recipient) problems.push('original recipient')
  if (drawn.asset !== asset) problems.push('asset address')
  if (!Number.isInteger(drawn.serial) || drawn.serial < 1 || drawn.serial > NFT_TOTAL) problems.push('serial')
  if (view?.available?.has(drawn.serial)) problems.push('inventory still lists this serial')
  const series = drawn.metadata?.attributes?.find(a => a.trait_type === 'Series')?.value
  if (series !== 'Demo V2') problems.push('series metadata')
  if (problems.length) throw new Error('The draw result did not match: ' + problems.join(', '))
  return { ...drawn, design: coinOf(drawn.serial), transferred: drawn.owner !== drawn.recipient }
}

export function classifyNftError(error) {
  const text = [error?.message, ...(error?.logs ?? error?.transactionLogs ?? [])].join('\n')
  if (/SoldOut|custom program error: 0x1770|"Custom":\s*6000/i.test(text)) return 'soldout'
  if (/already in use/i.test(text)) return 'alreadyDrawn'
  if (/prior credit|insufficient (funds|lamports)/i.test(text)) return 'noFunds'
  if (/reject|denied|cancel/i.test(text) || error?.code === 4001) return 'rejected'
  return null
}

// Instruction errors from getSignatureStatuses: { InstructionError: [0, { Custom: 6000 }] }.
export const isSoldOutStatus = err => err?.InstructionError?.[1]?.Custom === 6000

export const nftMessages = {
  soldout: 'Edition V2 is sold out. No NFT was minted and nothing was charged beyond the network fee.',
  failed: 'The draw could not finish. Draw again to retry the same draw (it can never mint twice).',
  noFunds: 'Your wallet has no test SOL for the network fee and the NFT account. Get some test SOL, then try again.',
  rejected: 'You cancelled the signature in your wallet. Draw again to retry the same draw.',
  expired: 'The signature expired and nothing was minted yet. Draw again to retry the same draw.',
}
