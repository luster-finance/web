type Read<T> = { promise: Promise<T>; expiresAt: number }

/** A browser read can be reused until it expires. Concurrent callers share the same in-flight result. */
export class ReadCache<T> {
  private reads = new Map<string, Read<T>>()

  constructor(
    private readonly maxAge: number,
    private readonly now = Date.now,
  ) {}

  read(key: string, fetch: () => Promise<T>, reuse = true): Promise<T> {
    const time = this.now()
    const cached = this.reads.get(key)
    if (cached && (cached.expiresAt === Infinity || (reuse && cached.expiresAt > time)))
      return cached.promise
    for (const [oldKey, read] of this.reads) if (read.expiresAt <= time) this.reads.delete(oldKey)
    const read = {
      promise: Promise.resolve().then(fetch),
      expiresAt: Infinity,
    }
    this.reads.set(key, read)
    void read.promise.then(
      () => {
        read.expiresAt = this.now() + this.maxAge
      },
      () => {
        if (this.reads.get(key) === read) this.reads.delete(key)
      },
    )
    return read.promise
  }

  clear() {
    this.reads.clear()
  }
}
