import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { chunkPath, releaseId } from "../src/client-errors/event.ts"

const [mode, buildRoot = "."] = process.argv.slice(2)
const root = join(buildRoot, "dist/client")
const maps = join(buildRoot, ".wrangler/client-errors")
const config = await Bun.file(join(buildRoot, "dist/server/wrangler.json")).json()
const bucket = config.r2_buckets?.find(
  (binding: { binding: string }) => binding.binding === "CLIENT_ERROR_MAPS",
)?.bucket_name
const { release, chunks } = await Bun.file(join(maps, "build.json")).json()
if (
  !bucket ||
  !releaseId.test(release) ||
  !Array.isArray(chunks) ||
  !chunks.length ||
  chunks.some((chunk) => typeof chunk !== "string" || !chunkPath.test("/" + chunk))
)
  throw Error("Invalid private map manifest or Worker binding")
if (
  readdirSync(root, { recursive: true, encoding: "utf8" }).some((path) => path.endsWith(".map")) ||
  !chunks.some((chunk) => readFileSync(join(root, chunk), "utf8").includes(release))
)
  throw Error("Public assets do not match the private map build")
const staging = join(maps, release)
if (mode !== "--remote" && mode !== "--local")
  throw Error("Choose --local or --remote for the map upload")
for (let start = 0; start < chunks.length; start += 6) {
  await Promise.all(
    chunks.slice(start, start + 6).map(async (chunk: string) => {
      const path = chunk + ".map"
      await Bun.$`wrangler r2 object put ${bucket + "/client-errors/" + release + "/" + path} ${mode} --file ${join(staging, path)} --content-type application/json`.quiet()
    }),
  )
}
console.log("Uploaded", chunks.length, "private client maps for", release)
