const readDeadlineMs = 20_000

/** Cancels a browser read at its deadline and discards results from readers that settle after cancellation. */
export async function readWithDeadline<T>(lifetime: AbortSignal, timeoutMessage: string, read: (signal: AbortSignal) => Promise<T>, timeoutMs = readDeadlineMs): Promise<T> {
  const deadline = new AbortController()
  const signal = AbortSignal.any([lifetime, deadline.signal])
  signal.throwIfAborted()
  const timer = window.setTimeout(() => deadline.abort(new Error(timeoutMessage)), timeoutMs)
  let onAbort!: () => void
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([read(signal), interrupted])
  } finally {
    window.clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}
