import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"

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

// Third-party wire formats, tool versions and hashes belong to their upstream owners.
const generation =
  /(?:^|[^a-z0-9])v\d+(?=$|[^a-z0-9])|(?:handle|edition|inventory|luster)[_-]?v\d+|\b(?:coin[_-](?:nft|draw)|lusquot\d+|legacy)\b|旧版/i
for (const path of paths.filter(Boolean)) {
  if (!existsSync(path)) continue
  const authored = /\.(?:[cm]?tsx?|md|jsonc?|ya?ml)$/.test(path) || path === ".env.example"
  const source = authored && path !== "scripts/check-source.ts" ? readFileSync(path, "utf8") : ""
  const localNames = source
    // Issued Devnet assets carry this frozen metadata URI on chain.
    .replaceAll("inventory/v3/", "")
    .replace(/https:\/\/(?:[\w.-]+\.)?(?:coingecko\.com|frankfurter\.dev)\/(?:api\/)?v\d+/gi, "")
    .replace(
      /(?:actions\/[\w-]+|oven-sh\/setup-bun|pullfrog\/pullfrog)@v\d+|sBPF v\d+|fulfill_v\d+/g,
      "",
    )
    .replace("https://litellm.example.com/v1", "")
    .replace("model: opencode-go/deepseek-v4.1-flash", "")
    .replace(/supportedTransactionVersions: \["legacy", 0\]/g, "")
  if (generation.test(path) || generation.test(localNames)) {
    console.error(`Use the feature's current name in ${path}`)
    process.exitCode = 1
  }
}
