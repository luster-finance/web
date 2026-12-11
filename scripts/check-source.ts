import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { Script } from "node:vm"

const paths = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
  { encoding: "utf8" },
).split("\0")
const javascript = paths.filter((path) => /\.(?:[cm]?js|jsx)$/i.test(path))
if (javascript.length) {
  console.error("Use TypeScript for authored sources:\n" + javascript.join("\n"))
  process.exitCode = 1
}

// The coin route ships this TypeScript source verbatim as a classic browser script.
const photoEntry = "src/edition/coin-photo-entry.ts"
new Script(readFileSync(photoEntry, "utf8"), { filename: photoEntry })
