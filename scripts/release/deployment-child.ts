import { command } from "./process"

// This subprocess keeps the traffic lock (fd 3), and has its own Wrangler
// deadline even if the release process is killed.
try {
  await command("配分変更", process.argv.slice(2), { timeout: 40_000, lockDescriptor: 3 })
} catch {
  process.exitCode = 1
}
