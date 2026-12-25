/** What `within` rejects with, so a caller can tell silence from a failure. */
export class NoAnswer extends Error {}

/**
 * Rejects when `read` takes longer than `ms`. A connection that goes silent neither answers nor fails, so without
 * this the page would wait for as long as it is open. An answer that comes later is dropped.
 */
export async function within<T>(ms: number, read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new NoAnswer(`No answer in ${ms} ms`)), ms)
  })
  try {
    return await Promise.race([read, late])
  } finally {
    clearTimeout(timer)
  }
}
