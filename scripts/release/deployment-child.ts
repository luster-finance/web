import { requireTrafficDeadline, TrafficWriteNotStarted } from "./clock"
import { command } from "./process"

// This subprocess keeps the traffic lock (fd 3), and has its own Wrangler
// deadline even if the release process is killed.
try {
  const [deadline, ...args] = process.argv.slice(2)
  await command("配分変更", args, {
    timeout: 40_000,
    lockDescriptor: 3,
    beforeSpawn: deadline ? () => requireTrafficDeadline(Number(deadline)) : undefined,
  })
} catch (error) {
  if (error instanceof TrafficWriteNotStarted) console.log("traffic-deadline-before-write")
  else process.exitCode = 1
}
