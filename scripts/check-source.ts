import { execFileSync } from "node:child_process"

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
