import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping"

import { chunkPath, record, safeEvent } from "../src/client-errors/event"
import type { ClientErrorLimits } from "./env"
import { networkOf } from "./network"

export interface MapBucket {
  get(key: string): Promise<{ size: number; text(): Promise<string> } | null>
}
const byteLimit = 32 * 1024
async function readBody(request: Request) {
  if (Number(request.headers.get("content-length")) > byteLimit) return null
  const reader = request.body?.getReader()
  if (!reader) return ""
  const decoder = new TextDecoder("utf-8", { fatal: true })
  let bytes = 0,
    body = ""
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return body + decoder.decode()
      bytes += value.byteLength
      if (bytes > byteLimit) {
        await reader.cancel()
        return null
      }
      body += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}
type Report = NonNullable<ReturnType<typeof safeEvent>>
async function restore(report: Report, bucket: MapBucket) {
  const frames = report.exception.values[0].stacktrace.frames
  const maps = new Map<string, TraceMap | null>()
  const restored = []
  for (const frame of frames.slice().reverse()) {
    const { filename, lineno, colno } = frame
    let original
    if (chunkPath.test(filename) && lineno && colno) {
      try {
        if (!maps.has(filename) && maps.size < 4) {
          maps.set(filename, null)
          const object = await bucket.get("client-errors/" + report.release + filename + ".map")
          if (object && object.size <= 2 * 1024 * 1024)
            maps.set(filename, new TraceMap(await object.text()))
        }
        const map = maps.get(filename)
        if (map) {
          const point = originalPositionFor(map, { line: lineno, column: colno - 1 })
          const file = /^(?:\.\.\/)*(src\/(?:[\w.-]+\/)*[\w.-]+\.[cm]?[jt]sx?)$/.exec(
            point.source ?? "",
          )?.[1]
          if (file && file.length <= 240 && point.line && point.column !== null)
            original = { file, line: point.line, column: point.column + 1 }
        }
      } catch {
        /* Missing or unreadable maps leave the generated frame available. */
      }
    }
    restored.push(original ? { ...frame, original } : frame)
  }
  return restored.reverse()
}
export async function ingest(
  request: Request,
  bucket: MapBucket,
  log: (event: unknown) => void,
  limits: ClientErrorLimits = {},
) {
  const origin = new URL(request.url).origin
  if (request.headers.get("origin") !== origin) return new Response(null, { status: 403 })
  if (request.headers.get("content-type")?.split(";")[0] !== "application/x-sentry-envelope")
    return new Response(null, { status: 415 })

  const { CLIENT_ERROR_IP_LIMITER: network, CLIENT_ERROR_TOTAL_LIMITER: total } = limits
  try {
    if (network) {
      const ip = request.headers.get("cf-connecting-ip") ?? "unknown"
      if (!(await network.limit({ key: networkOf(ip) })).success)
        return new Response(null, { status: 429 })
    }
    if (total && !(await total.limit({ key: "all" })).success)
      return new Response(null, { status: 429 })
  } catch {
    return new Response(null, { status: 503 })
  }

  let event
  try {
    const body = await readBody(request)
    if (body === null) return new Response(null, { status: 413 })
    const parts = body.trimEnd().split("\n", 4)
    if (parts.length === 3 && record(JSON.parse(parts[1])).type === "event") {
      const candidate = safeEvent(JSON.parse(parts[2]), origin)
      if (record(JSON.parse(parts[0])).event_id === candidate?.event_id) event = candidate
    }
  } catch {
    /* Treat malformed bytes and JSON alike. */
  }
  if (!event) return new Response(null, { status: 400 })
  const error = event.exception.values[0]
  log({
    message: "client-error",
    event_id: event.event_id,
    release: event.release,
    exception: error.type,
    ...(error.value ? { reason: error.value } : {}),
    mechanism: error.mechanism.type,
    frames: await restore(event, bucket),
    breadcrumbs: event.breadcrumbs,
  })
  return new Response(null, { status: 204 })
}
