// Turns the frames capture-sheet-motion.ts wrote into filmstrips, and two labels into before/after pairs.
//
//   bun e2e/compose-sheet-motion.ts strips <label>
//   bun e2e/compose-sheet-motion.ts compare <before-label> <after-label> [before-name] [after-name]
//
// strips:  shots/lus-143/<label>/<config>/strips/<scenario>--<nn>-<beat>.png, one frame per 50 ms left to right,
//          and summary.json with what the real-time run measured for every beat.
// compare: shots/lus-143/compare-<before>-<after>/<config>/<scenario>--<nn>-<beat>.png (before above after) and
//          <scenario>.mp4 (before left, after right). Needs ImageMagick (`magick`) and ffmpeg on the PATH.
import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"

const [mode, first = "", second = "", beforeName = first, afterName = second] =
  process.argv.slice(2)
const root = "shots/lus-143"
const font = "/System/Library/Fonts/Menlo.ttc"

type Frames = {
  beat: string
  viewport: { width: number; height: number }
  tracked: number
  frames: { t: number; file: string; rects: number[][] }[]
}
type Sample = {
  t: number
  items: {
    key: string
    shown: boolean
    opacity: number
    y: number
    scale: number
    top: number
    height: number
    backdrop: number | null
    closing: boolean
  }[]
}

const dirs = async (path: string) =>
  existsSync(path)
    ? (await readdir(path, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    : []

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, { encoding: "utf8" })
  if (result.status !== 0)
    throw new Error(`${command} failed: ${result.stderr.slice(-400)}\n${args.join(" ")}`)
}

// The part of the page the overlay moves through. A phone frame is kept whole.
function region({ viewport, frames }: Frames) {
  const rects = frames.flatMap((frame) => frame.rects).filter(([, , w, h]) => w! > 0 && h! > 0)
  if (viewport.width < 640 || !rects.length) return { x: 0, y: 0, ...viewport }
  const pad = 56
  const left = Math.max(0, Math.min(...rects.map(([x]) => x!)) - pad)
  const top = Math.max(0, Math.min(...rects.map(([, y]) => y!)) - pad)
  const right = Math.min(viewport.width, Math.max(...rects.map(([x, , w]) => x! + w!)) + pad)
  const bottom = Math.min(viewport.height, Math.max(...rects.map(([, y, , h]) => y! + h!)) + pad)
  return { x: left, y: top, width: right - left, height: bottom - top }
}

async function strip(folder: string, title: string, target: string) {
  const data: Frames = JSON.parse(await readFile(`${folder}/frames.json`, "utf8"))
  const box = region(data)
  const scale = data.viewport.width < 640 ? 2 : 1
  const height = Math.min(420, box.height)
  const args = ["montage", "-font", font, "-pointsize", "13"]
  for (const frame of data.frames)
    args.push(
      "-label",
      `${frame.t} ms`,
      "(",
      `${folder}/${frame.file}`,
      "-crop",
      `${box.width * scale}x${box.height * scale}+${box.x * scale}+${box.y * scale}`,
      "+repage",
      "-resize",
      `x${height}`,
      ")",
    )
  args.push("-tile", "x1", "-geometry", "+3+3", "-background", "white", "-title", title, target)
  run("magick", args)
}

// What moved in the real-time run: when the overlay first changed, when it last changed, and its path between.
function measure(samples: Sample[]) {
  const keys = [...new Set(samples.flatMap((sample) => sample.items.map((item) => item.key)))]
  return keys.map((key) => {
    const path = samples.map((sample) => ({
      t: sample.t,
      item: sample.items.find((item) => item.key === key),
    }))
    const states = path.map(({ item }) =>
      !item
        ? "gone"
        : !item.shown
          ? "hidden"
          : `o${item.opacity} y${item.y} s${item.scale} b${item.backdrop ?? "-"}`,
    )
    const changes = states.flatMap((state, index) => (state === states[index - 1] ? [] : [index]))
    return {
      key,
      firstChange: path[changes[1] ?? 0]?.t ?? null,
      lastChange: path[changes.at(-1) ?? 0]?.t ?? null,
      steps: changes.length - 1,
      path: changes.map((index) => `${path[index]!.t}:${states[index]}`),
    }
  })
}

async function strips(label: string) {
  for (const config of await dirs(`${root}/${label}`)) {
    const base = `${root}/${label}/${config}`
    await mkdir(`${base}/strips`, { recursive: true })
    const summary: Record<string, unknown> = {}
    for (const scenario of await dirs(`${base}/frames`)) {
      for (const beat of await dirs(`${base}/frames/${scenario}`)) {
        const folder = `${base}/frames/${scenario}/${beat}`
        if (!existsSync(`${folder}/frames.json`)) continue
        await strip(
          folder,
          `${label} / ${config} / ${scenario} / ${beat}`,
          `${base}/strips/${scenario}--${beat}.png`,
        )
      }
      const trace = `${base}/trace/${scenario}.json`
      if (existsSync(trace)) {
        const beats: Record<string, Sample[]> = JSON.parse(await readFile(trace, "utf8"))
        summary[scenario] = Object.fromEntries(
          Object.entries(beats).map(([beat, samples]) => [beat, measure(samples)]),
        )
      }
    }
    await writeFile(`${base}/summary.json`, JSON.stringify(summary, null, 1))
    console.log(base, "strips written")
  }
}

async function compare(before: string, after: string) {
  const out = `${root}/compare-${before}-${after}`
  for (const config of await dirs(`${root}/${before}`)) {
    if (!existsSync(`${root}/${after}/${config}`)) continue
    await mkdir(`${out}/${config}`, { recursive: true })
    const side = (label: string) => `${root}/${label}/${config}`
    for (const file of existsSync(`${side(before)}/strips`)
      ? (await readdir(`${side(before)}/strips`)).sort()
      : []) {
      // Beat numbers can differ when one build could not run a step; the names pair them.
      const name = file.replace(/--\d+-/, "--")
      const pair = existsSync(`${side(after)}/strips`)
        ? (await readdir(`${side(after)}/strips`)).find(
            (other) => other.replace(/--\d+-/, "--") === name,
          )
        : undefined
      if (!pair) continue
      const labelled = (path: string, text: string) => [
        "(",
        path,
        "-background",
        "#16140f",
        "-gravity",
        "north",
        "-splice",
        "0x26",
        "-fill",
        "white",
        "-font",
        font,
        "-pointsize",
        "15",
        "-gravity",
        "northwest",
        "-annotate",
        "+8+4",
        text,
        ")",
      ]
      run("magick", [
        ...labelled(`${side(before)}/strips/${file}`, `BEFORE  ${beforeName}`),
        ...labelled(`${side(after)}/strips/${pair}`, `AFTER   ${afterName}`),
        "-background",
        "white",
        "-append",
        `${out}/${config}/${name}`,
      ])
    }
    for (const clip of existsSync(`${side(before)}/video`)
      ? (await readdir(`${side(before)}/video`)).filter((file) => file.endsWith(".webm")).sort()
      : []) {
      const other = `${side(after)}/video/${clip}`
      if (!existsSync(other)) continue
      const scenario = clip.replace(".webm", "")
      // Both clips start half a second before their first press, so the same presses play side by side.
      const offset = async (label: string) => {
        const log = `${side(label)}/log-${scenario}-video.json`
        if (!existsSync(log)) return 0
        const { outcomes } = JSON.parse(await readFile(log, "utf8"))
        return Math.max(0, ((outcomes?.[0]?.at ?? 500) - 500) / 1000)
      }
      run("ffmpeg", [
        "-y",
        "-loglevel",
        "error",
        "-ss",
        String(await offset(before)),
        "-i",
        `${side(before)}/video/${clip}`,
        "-ss",
        String(await offset(after)),
        "-i",
        other,
        "-filter_complex",
        "[0:v]pad=iw+16:ih:0:0:white[a];[a][1:v]hstack=shortest=1,pad=ceil(iw/2)*2:ceil(ih/2)*2[v]",
        "-map",
        "[v]",
        "-c:v",
        "h264_videotoolbox",
        "-b:v",
        "6M",
        "-pix_fmt",
        "yuv420p",
        `${out}/${config}/${scenario}.mp4`,
      ])
    }
    console.log(`${out}/${config}`, "compared")
  }
}

if (mode === "strips" && first) await strips(first)
else if (mode === "compare" && first && second) await compare(first, second)
else {
  console.error("usage: compose-sheet-motion.ts strips <label> | compare <before> <after>")
  process.exit(1)
}
