/** Runs a task in idle time once the page has loaded, so it never competes with the first paint. */
export function whenIdle(task: () => void) {
  const scope = new AbortController()
  const start = () => {
    if (!("requestIdleCallback" in window)) {
      const timer = setTimeout(task, 200)
      scope.signal.addEventListener("abort", () => clearTimeout(timer))
      return
    }
    const handle = requestIdleCallback(task)
    scope.signal.addEventListener("abort", () => cancelIdleCallback(handle))
  }
  if (document.readyState === "complete") start()
  else window.addEventListener("load", start, { once: true, signal: scope.signal })
  return () => scope.abort()
}
