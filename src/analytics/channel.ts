export function openChannel(id: string) {
  const channel = new MessageChannel()
  const frame = document.createElement("iframe")
  frame.hidden = true
  frame.title = "Analytics"
  frame.sandbox.add("allow-scripts")
  frame.referrerPolicy = "no-referrer"
  frame.addEventListener(
    "load",
    () => {
      frame.contentWindow?.postMessage(id, "*", [channel.port2])
    },
    { once: true },
  )
  frame.src = "/analytics/frame"
  document.body.append(frame)
  return {
    send: (hit: unknown) => channel.port1.postMessage(hit),
    close() {
      channel.port1.close()
      frame.remove()
    },
  }
}
