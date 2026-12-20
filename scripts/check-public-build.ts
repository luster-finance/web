import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const reviewMarker =
  /pack-measure|最後まで引いても大丈夫です|pack-grail|pack-unknown|design-review:switch-wallet|fullVersionList|fixed-checkout-pr-preview|Simulated wallet approval|Simulated purchase\. No transaction is sent\./

for (const directory of ["dist/server", "dist/client"]) {
  const files = readdirSync(directory, { recursive: true, withFileTypes: true }).filter(
    (entry) => entry.isFile() && /\.(js|css)$/.test(entry.name),
  )
  if (!files.length) throw new Error(`No JavaScript or CSS to inspect in ${directory}`)
  for (const file of files) {
    const path = join(file.parentPath, file.name)
    if (reviewMarker.test(readFileSync(path, "utf8"))) {
      console.error(`Review marker found in ${path}`)
      process.exitCode = 1
    }
  }
  console.log(`Scanned ${files.length} files in ${directory}`)
}
