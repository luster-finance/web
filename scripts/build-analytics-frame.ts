import { createHash } from "node:crypto"
import { mkdir } from "node:fs/promises"

const parent = process.argv[2] ?? "https://testnet.luster.finance"
if (
  parent !== "https://testnet.luster.finance" &&
  !/^https:\/\/[a-f0-9]{8}-luster-lus69-preview\.yamadaasuma\.workers\.dev$/.test(parent)
)
  throw Error("The frame parent must be the application or a fixed isolated preview")

// Compile the same browser entry used by the app fixture. The Worker contains only this script and its HTML.
const tag = await Bun.build({
  entrypoints: ["src/analytics/frame.ts"],
  target: "browser",
  minify: true,
})
if (!tag.success || tag.outputs.length !== 1)
  throw Error("Could not build the tag bootstrap", { cause: tag.logs })
const script = await tag.outputs[0].text()
const hash = createHash("sha256").update(script).digest("hex")
const worker = await Bun.build({
  entrypoints: ["analytics-frame/entry.ts"],
  target: "browser",
  minify: true,
  define: {
    FRAME_SCRIPT: JSON.stringify(script),
    FRAME_PATH: JSON.stringify("/assets/" + hash + ".js"),
    FRAME_PARENT: JSON.stringify(parent),
  },
})
if (!worker.success || worker.outputs.length !== 1)
  throw Error("Could not build the frame Worker", { cause: worker.logs })
await mkdir("dist/analytics-frame", { recursive: true })
await Bun.write("dist/analytics-frame/index.mjs", worker.outputs[0])
