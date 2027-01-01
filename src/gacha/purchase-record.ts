import type { BlockAnswer } from "./block-check"

/** A finished purchase as the page saves it. It is only shown, never used to decide who owns a coin. */
export type PurchaseResult = {
  serial: number
  poolBefore: number
  buyer: string
  ticket: string
  /** The value of a recent block that the draw mixed in, and the slot the purchase landed in. */
  blockValue: string
  slot: number
}

/** A signed purchase whose end the page has not seen. It is saved before the transaction is sent. */
export type OpenPurchase = {
  requestId: string
  ticket: string
  /** Lamports the buyer signed for. */
  paid: number
  signature: string
  /** Past this block height the network no longer accepts the transaction. */
  lastValidBlockHeight: number
  /** The finalized purchase was observed before the result was saved. */
  confirmed?: true
}

export type SavedPurchase = PurchaseResult & {
  at: number
  signature: string
  /** Older saved results only have the settlement signature. */
  purchaseSignature?: string
  /** Missing until two providers gave a final answer. A saved answer is never read again. */
  check?: BlockAnswer
}

/** A purchase the chain paid back. */
export type RefundedPurchase = {
  ticket: string
  /** Lamports that came back: what the purchase paid. */
  paid: number
  at: number
  purchaseSignature?: string
  /** The transaction that paid it back. Missing when the history could not tell which one did. */
  signature?: string
}

export type PurchaseRecord = {
  open?: OpenPurchase
  results: SavedPurchase[]
  refunds: RefundedPurchase[]
}

const list = <T>(value: T[] | undefined) => (Array.isArray(value) ? value : [])
/**
 * Newest first, and once per ticket, however often its end is read. A tab that could not read the transaction of an
 * end keeps the one another tab saved.
 */
function adding<T extends { ticket: string; signature?: string }>(entry: T, saved: T[]) {
  const signature =
    entry.signature ?? saved.find(({ ticket }) => ticket === entry.ticket)?.signature
  return [
    { ...entry, ...(signature && { signature }) },
    ...saved.filter(({ ticket }) => ticket !== entry.ticket),
  ]
}

const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const isCount = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0

function isOpen(value: OpenPurchase | undefined) {
  return (
    !!value &&
    /^[0-9a-f]{32}$/.test(value.requestId) &&
    address.test(value.ticket) &&
    isCount(value.paid) &&
    /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value.signature) &&
    isCount(value.lastValidBlockHeight)
  )
}

/** A restoration guard before the session identifies which wallet's record to read. */
export function hasUnopenedPurchases(program: string): boolean {
  const prefix = `luster-draw:${program}:`
  try {
    const storage = localStorage
    return Object.keys(storage).some((key) => {
      if (!key.startsWith(prefix)) return false
      const raw = storage.getItem(key)
      try {
        const saved: Partial<PurchaseRecord> | null = JSON.parse(raw ?? "null")
        return isOpen(saved?.open)
      } catch {
        return false
      }
    })
  } catch {
    return false
  }
}

/** Every tab holds the update lock for a moment. A browser can stop a hidden tab right there. */
export const UPDATE_WAIT_MS = 5_000
/**
 * A write to localStorage reaches the other tabs a little later, in Safari after they could already have the lock.
 * Keeping the lock this long lets the next tab read it.
 */
export const SHARE_MS = 100

/**
 * Runs one short update at a time across tabs, and resolves with whether it wrote. Rejects without running it when the
 * browser has no Web Locks or the wait is over, so nothing is written unprotected or late. The caller goes on in the
 * same task as the write, so what the update checked still holds there.
 */
export const updateAlone = (name: string, update: () => boolean) =>
  new Promise<boolean>((resolve, reject) => {
    navigator.locks
      .request(name, { signal: AbortSignal.timeout(UPDATE_WAIT_MS) }, async () => {
        const wrote = update()
        resolve(wrote)
        if (wrote) await new Promise((shared) => setTimeout(shared, SHARE_MS))
      })
      .catch(reject)
  })

/**
 * One buyer's purchases from one program, which has one fixed pool. The key shares no prefix with the free draw's records, which an earlier
 * version of the site finds by theirs, so neither version reads the other's.
 *
 * Every update reads and writes under its own lock. A purchase holds the lock named `key` while the wallet is open and
 * takes the update lock inside it, never the other way round. Every update rejects when it could not be saved.
 */
export function purchaseRecord(
  storage: Pick<Storage, "getItem" | "setItem">,
  { program, buyer }: { program: string; buyer: string },
  alone: (name: string, update: () => boolean) => Promise<boolean> = updateAlone,
) {
  const key = ["luster-draw", program, buyer].join(":")

  function read(): PurchaseRecord {
    try {
      const saved: Partial<PurchaseRecord> | null = JSON.parse(storage.getItem(key) ?? "null")
      return {
        ...(isOpen(saved?.open) && { open: saved!.open }),
        results: list(saved?.results),
        refunds: list(saved?.refunds),
      }
    } catch {
      return { results: [], refunds: [] }
    }
  }
  /** The change must not wait for anything: the lock covers one read and one write. Null writes nothing. */
  const update = (change: (saved: PurchaseRecord) => PurchaseRecord | null) =>
    alone(key + ":update", () => {
      const next = change(read())
      if (next) storage.setItem(key, JSON.stringify(next))
      return next !== null
    })

  function history(open: OpenPurchase, saved: Partial<PurchaseRecord>) {
    const results = list(saved.results)
    const refunds = list(saved.refunds)
    const sameSignature = (entry: { purchaseSignature?: string }) =>
      entry?.purchaseSignature === open.signature
    return {
      result: results.find((entry) => entry?.ticket === open.ticket && entry.buyer === buyer),
      confirmed: results.some(sameSignature) || refunds.some(sameSignature),
    }
  }

  return {
    key,
    read,
    history,
    hasOpen: (ticket: string) => read().open?.ticket === ticket,
    /** Rejects when no update can run now. Writes nothing. */
    ready: () => update(() => null),
    /** `still` is asked right before the write. False means it no longer held, and nothing was saved. */
    open: (open: OpenPurchase, still = () => true) =>
      update((saved) => (still() ? { ...saved, open } : null)),
    confirm: (signature: string) =>
      update((saved) =>
        saved.open?.signature === signature && saved.open.confirmed !== true
          ? { ...saved, open: { ...saved.open, confirmed: true } }
          : null,
      ),
    async closeUnreceived(purchase: OpenPurchase, still: () => boolean) {
      let alreadyClosed = false
      const wrote = await alone(key + ":update", () => {
        const raw = storage.getItem(key)
        const saved: Partial<PurchaseRecord> = raw === null ? {} : JSON.parse(raw)
        if (
          !saved ||
          typeof saved !== "object" ||
          Array.isArray(saved) ||
          (saved.open !== undefined && !isOpen(saved.open)) ||
          !still()
        )
          return false
        const { open } = saved
        if (
          open &&
          (open.ticket !== purchase.ticket ||
            open.signature !== purchase.signature ||
            open.confirmed)
        )
          return false
        const { result, confirmed } = history(purchase, saved)
        if (result || confirmed) return false
        if (!open) {
          alreadyClosed = true
          return false
        }
        storage.setItem(key, JSON.stringify({ ...saved, open: undefined }))
        return true
      })
      return wrote || alreadyClosed
    },
    /** If shown, save the verified result and clear its open record in the same write. */
    deliver: (ticket: string, result: SavedPurchase, shown = false) =>
      update(({ open, results, refunds }) => {
        const clearOpen = shown && open?.ticket === ticket
        const saved = results.find(
          (entry) => entry.ticket === ticket && entry.buyer === result.buyer,
        )
        let delivered = results
        if (!saved) delivered = adding(result, results)
        else if (!saved.check && result.check)
          delivered = results.map((entry) =>
            entry === saved ? { ...entry, check: result.check } : entry,
          )
        if (delivered === results && !clearOpen) return null
        return { ...(open && !clearOpen && { open }), results: delivered, refunds }
      }),
    /** Ends the open purchase if `still` holds right before the write, and keeps a refund alongside past results. */
    close: (
      ticket: string,
      { refunded, still = () => true }: { refunded?: RefundedPurchase; still?: () => boolean } = {},
    ) =>
      update(({ open, results, refunds }) => {
        if (!still()) return null
        return {
          ...(open && open.ticket !== ticket && { open }),
          results,
          refunds: refunded ? adding(refunded, refunds) : refunds,
        }
      }),
    check: (ticket: string, check: BlockAnswer) =>
      update((record) => {
        if (!record.results.some((saved) => saved.ticket === ticket && !saved.check)) return null
        return {
          ...record,
          results: record.results.map((saved) =>
            saved.ticket === ticket && !saved.check ? { ...saved, check } : saved,
          ),
        }
      }),
  }
}
