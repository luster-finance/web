// Generates the last keyframe from the first one with gemini-3-pro-image (generateContent, 9:16, 2K).
// Usage: CONFIRM_PAID=1 bun run docs/mocks/lus-98/scripts/last-frame.ts <attempt-name>
// Env: GEMINI_API_KEY. Writes .work/last-<attempt>-raw.png and keyframes/last-<attempt>-9x16.png (1080x1920).
import { $ } from "bun"

import { PRICE, ROOT, WORK, gate, log } from "./paid"
import { LAST_FRAME_PROMPT } from "./prompts"

const attempt = process.argv[2] ?? "a"
const model = "gemini-3-pro-image"
const usd = PRICE[model].output2K + PRICE[model].inputImage
gate(`${model} last frame ${attempt}`, usd)

const first = Buffer.from(
  await Bun.file(`${ROOT}/keyframes/first-9x16.png`).arrayBuffer(),
).toString("base64")
const res = await fetch(
  `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
  {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": process.env.GEMINI_API_KEY ?? "",
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: LAST_FRAME_PROMPT },
            { inlineData: { mimeType: "image/png", data: first } },
          ],
        },
      ],
      generationConfig: {
        responseModalities: ["IMAGE"],
        imageConfig: { aspectRatio: "9:16", imageSize: "2K" },
      },
    }),
  },
)
const body = (await res.json()) as {
  candidates?: { content?: { parts?: { inlineData?: { data: string } }[] } }[]
  usageMetadata?: unknown
  error?: { message: string }
}
const image = body.candidates?.[0]?.content?.parts?.find((p) => p.inlineData)?.inlineData?.data
// Google bills a request that returns an image; a 4xx/5xx or an empty answer is not billed.
log({
  model,
  kind: "last-frame",
  attempt,
  status: res.status,
  billed: !!image,
  usd: image ? usd : 0,
  usage: body.usageMetadata,
})
if (!image)
  throw new Error(
    `no image: ${res.status} ${body.error?.message ?? JSON.stringify(body).slice(0, 400)}`,
  )
const raw = `${WORK}/last-${attempt}-raw.png`
await Bun.write(raw, Buffer.from(image, "base64"))
const out = `${ROOT}/keyframes/last-${attempt}-9x16.png`
await $`magick ${raw} -filter Lanczos -resize 1080x1920! -strip PNG24:${out}`
console.log(`${out} (raw ${(await $`magick identify -format %wx%h ${raw}`.text()).trim()})`)
