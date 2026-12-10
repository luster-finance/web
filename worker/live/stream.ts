// GET /api/live/stream: the indexer's SSE feed, passed through to the browser. Frame ids are the indexer's
// cursors, so a browser that reconnects sends `Last-Event-ID` and the feed resumes where it stopped. The
// indexer answers `event: reset` when a cursor is outside its replay window; the page then takes a new snapshot.
import { IndexerError, type Indexer } from "../indexer/client.ts"

const digits = (value: string | null) => (value && /^\d{1,16}$/.test(value) ? value : null)

export async function handleStream(request: Request, indexer: Indexer) {
  const cursor = new URL(request.url).searchParams.get("cursor")
  const lastEventId = request.headers.get("last-event-id")
  if ((cursor && !digits(cursor)) || (lastEventId && !digits(lastEventId)))
    return Response.json({ error: "Invalid cursor", code: "bad_request" }, { status: 400 })
  let upstream: Response
  try {
    upstream = await indexer.stream({ cursor, lastEventId }, request.signal)
  } catch (error) {
    console.error("indexer stream", error instanceof IndexerError ? error.message : error)
    upstream = new Response(null, { status: 502 })
  }
  if (!upstream.ok || !upstream.body) {
    await upstream.body?.cancel().catch(() => {})
    // EventSource does not retry after a non-200 answer; the page's own backoff reopens the feed.
    return Response.json(
      { error: "The live feed is unavailable. Retrying.", code: "upstream" },
      { status: 503, headers: { "cache-control": "no-store" } },
    )
  }
  return new Response(upstream.body, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  })
}
