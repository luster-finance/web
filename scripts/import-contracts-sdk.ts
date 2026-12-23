// Copies the draw SDK of luster-finance/contracts, byte for byte, from one commit of a local clone.
//   bun scripts/import-contracts-sdk.ts <contracts clone> <commit>
import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const FILES = [
  "gacha.mts",
  "payments.mts",
  "idl/gacha.json",
  "idl/payments.json",
  "types/gacha.ts",
  "types/payments.ts",
]
const target = fileURLToPath(new URL("../src/contracts/idl/sdk/", import.meta.url))

const [clone, revision] = process.argv.slice(2)
if (!clone || !revision) {
  console.error("Usage: bun scripts/import-contracts-sdk.ts <contracts clone> <commit>")
  process.exit(1)
}
const git = (...args: string[]) =>
  execFileSync("git", ["-C", clone, ...args], { maxBuffer: 2 ** 26 })
const commit = git("rev-parse", "--verify", `${revision}^{commit}`).toString().trim()

// Read everything before touching the target, so a missing file leaves the current copy in place.
const copies = FILES.map((file) => ({
  file,
  blob: git("rev-parse", "--verify", `${commit}:client/${file}`).toString().trim(),
  content: git("show", `${commit}:client/${file}`),
}))

rmSync(target, { recursive: true, force: true })
for (const { file, content } of copies) {
  mkdirSync(dirname(join(target, file)), { recursive: true })
  writeFileSync(join(target, file), content)
}
const source = {
  repository: "luster-finance/contracts",
  commit,
  directory: "client",
  blobs: Object.fromEntries(copies.map(({ file, blob }) => [file, blob])),
}
writeFileSync(join(target, "source.json"), JSON.stringify(source, null, 2) + "\n")
console.log(`Copied ${copies.length} files from ${commit}`)
