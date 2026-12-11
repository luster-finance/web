// One Veo 3.1 image-to-video take from keyframes/first-9x16.png to keyframes/<last>.png.
// Usage: CONFIRM_PAID=1 bun run docs/mocks/lus-98/scripts/veo.ts <take> <fast|standard> <seconds 4|6|8> <720p|1080p|4k> <last-frame.png> [seed]
// Env: GOOGLE_CLOUD_PROJECT, GOOGLE_CLOUD_LOCATION (global -> us-central1); token from gcloud. Video bytes come
// back inline (no storageUri). Writes .work/<take>.mp4 and .work/<take>.json (the response without bytes).
import { PRICE, ROOT, WORK, gate, gcloudToken, log } from "./paid"
import { VIDEO_NEGATIVE_PROMPT, VIDEO_PROMPT } from "./prompts"

const [take, tier, secs, resolution, lastFrame, seed] = process.argv.slice(2)
if (!take || !tier || !secs || !resolution || !lastFrame) throw new Error("see usage")
const model = tier === "fast" ? "veo-3.1-fast-generate-001" : "veo-3.1-generate-001"
const perSecond = (PRICE[model] as Record<string, number>)[resolution]
if (!perSecond) throw new Error(`${model} has no ${resolution} output`)
const seconds = Number(secs)
const usd = perSecond * seconds
gate(`${model} ${take} ${seconds}s ${resolution}`, usd)

const project = process.env.GOOGLE_CLOUD_PROJECT
const env = process.env.GOOGLE_CLOUD_LOCATION
const loc = !env || env === "global" ? "us-central1" : env
const base = `https://${loc}-aiplatform.googleapis.com/v1/projects/${project}/locations/${loc}/publishers/google/models/${model}`
const png = async (p: string) => ({
  mimeType: "image/png",
  bytesBase64Encoded: Buffer.from(await Bun.file(p).arrayBuffer()).toString("base64"),
})
const parameters = {
  aspectRatio: "9:16",
  resolution,
  durationSeconds: seconds,
  generateAudio: false,
  sampleCount: 1,
  // "lossless" is too large to come back inline ("an output storage uri is required"), so the default
  // "optimized" is used; the delivered files are re-encoded to about 2 MB anyway.
  compressionQuality: "optimized",
  negativePrompt: VIDEO_NEGATIVE_PROMPT,
  ...(seed ? { seed: Number(seed) } : {}),
}
type Operation = {
  name?: string
  done?: boolean
  error?: { message?: string }
  response?: {
    raiMediaFilteredCount?: number
    videos?: { bytesBase64Encoded?: string; mimeType?: string }[]
  }
}
const call = async (verb: string, body: unknown) => {
  const res = await fetch(`${base}:${verb}`, {
    method: "POST",
    headers: { authorization: `Bearer ${await gcloudToken()}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json()) as Operation }
}
const start = await call("predictLongRunning", {
  instances: [
    {
      prompt: VIDEO_PROMPT,
      image: await png(`${ROOT}/keyframes/first-9x16.png`),
      lastFrame: await png(lastFrame),
    },
  ],
  parameters,
})
if (start.status !== 200) {
  log({
    model,
    kind: "video",
    take,
    parameters,
    status: start.status,
    billed: false,
    usd: 0,
    error: start.json.error?.message,
  })
  throw new Error(`start failed ${start.status}: ${start.json.error?.message}`)
}
const operationName = start.json.name ?? ""
console.log("operation", operationName.split("/").pop())
let op: Operation = {}
for (let i = 0; i < 90; i++) {
  await Bun.sleep(10_000)
  op = (await call("fetchPredictOperation", { operationName })).json
  if (op.done) break
}
const video = op.response?.videos?.[0]?.bytesBase64Encoded
log({
  model,
  kind: "video",
  take,
  parameters,
  operation: operationName.split("/").pop(),
  status: op.done ? (video ? "ok" : "no-video") : "timeout",
  // Veo bills generated seconds; a filtered or failed operation returns no video and is not billed.
  billed: !!video,
  usd: video ? usd : 0,
  raiMediaFilteredCount: op.response?.raiMediaFilteredCount,
  error: op.error?.message,
})
if (!video) throw new Error(`no video: ${JSON.stringify(op).slice(0, 600)}`)
await Bun.write(`${WORK}/${take}.mp4`, Buffer.from(video, "base64"))
const meta = structuredClone(op)
for (const v of meta.response?.videos ?? []) v.bytesBase64Encoded = `<${video.length} base64 chars>`
await Bun.write(`${WORK}/${take}.json`, JSON.stringify(meta, null, 2))
console.log(`${WORK}/${take}.mp4`)
