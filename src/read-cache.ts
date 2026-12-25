type Read<T> = { promise: Promise<T>; shareUntil: number; expiresAt: number }

/**
 * Callers join a read that is still on its way, so one that hangs has to end. Shorter than a purchase waits
 * (READ_MS in src/gacha/purchase.ts), so its next read asks anew.
 */
export const SHARED_READ_MS = 6_000

/** A cached answer can be reused until it expires. A pending read is shared while its sharing window is open. */
export class ReadCache<T> {
  private reads = new Map<string, Read<T>>()
  private answers = new Map<string, T>()

  /** `remember` keeps the last answer per key for `latest()`, for a fixed set of keys only. */
  constructor(
    private readonly maxAge: number,
    private readonly now = Date.now,
    private readonly remember = false,
    private readonly pendingMaxAge = Infinity,
  ) {}

  read(key: string, fetch: () => Promise<T>, reuse = true): Promise<T> {
    const time = this.now()
    const cached = this.reads.get(key)
    if (
      cached &&
      (cached.expiresAt === Infinity ? cached.shareUntil > time : reuse && cached.expiresAt > time)
    )
      return cached.promise
    for (const [oldKey, read] of this.reads) if (read.expiresAt <= time) this.reads.delete(oldKey)
    const read = {
      promise: Promise.resolve().then(fetch),
      shareUntil: time + this.pendingMaxAge,
      expiresAt: Infinity,
    }
    this.reads.set(key, read)
    void read.promise.then(
      (answer) => {
        read.expiresAt = this.now() + this.maxAge
        if (this.remember && this.reads.get(key) === read) this.answers.set(key, answer)
      },
      () => {
        if (this.reads.get(key) === read) this.reads.delete(key)
      },
    )
    return read.promise
  }

  /** The last answer however old, to show while a new read is on its way. Never a basis for a transaction. */
  latest(key: string) {
    return this.answers.get(key)
  }

  clear() {
    this.reads.clear()
    this.answers.clear()
  }
}
