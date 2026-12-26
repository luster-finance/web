import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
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

// Only the `test` of e2e/test.ts, which e2e/display-worker.ts extends, fails a test that reaches an outside address.
// These two run by hand against a real chain or a staged Worker.
const manual = ["e2e/purchase.devnet.spec.ts", "e2e/deployment-stages.spec.ts"]
const unguarded = paths.filter(
  (path) =>
    /^e2e\/.*\.spec\.ts$/.test(path) &&
    !manual.includes(path) &&
    existsSync(path) &&
    /import \{[^}]*\btest\b[^}]*\} from "@playwright\/test"/.test(readFileSync(path, "utf8")),
)
if (unguarded.length) {
  console.error('Import `test` from "./test" in browser tests:\n' + unguarded.join("\n"))
  process.exitCode = 1
}
