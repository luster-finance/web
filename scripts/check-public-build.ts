import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const reviewMarker =
  /pack-measure|最後まで引いても大丈夫です|pack-grail|fanfare-(?:review|gate|bar)|design-review:switch-wallet|fullVersionList|purchase-preview|purchase-review|draw-proof|Simulated wallet approval|Sample read failure|privy:wallet-reload-fixture|pack-(?:refund-reads|load-(?:pending|ready|arrives)|index-first)|preview-buyer-settlement/

// The routes this site no longer has. Their names must not come back with a copied file.
const retiredRoute =
  /\borao\b|magicblock|LUSQUOT1|coingecko|\/api\/pay\/|coin_draw|draw_paid|luster-v3:/i

for (const directory of ["dist/server", "dist/client"]) {
  const files = readdirSync(directory, { recursive: true, withFileTypes: true }).filter(
    (entry) => entry.isFile() && /\.(js|css)$/.test(entry.name),
  )
  if (!files.length) throw new Error(`No JavaScript or CSS to inspect in ${directory}`)
  for (const file of files) {
    const path = join(file.parentPath, file.name)
    const text = readFileSync(path, "utf8")
    for (const [name, pattern] of Object.entries({ reviewMarker, retiredRoute })) {
      const found = pattern.exec(text)
      if (!found) continue
      console.error(`${name} "${found[0]}" found in ${path}`)
      process.exitCode = 1
    }
  }
  console.log(`Scanned ${files.length} files in ${directory}`)
}
