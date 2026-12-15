import { assetAddress, inventorySize, poolAddress } from "../../src/contracts/inventory-draw"
import type { Detail, Events, IndexStatus, Inventory } from "../../src/inventory/types"
import application from "../../worker/entry"
import { json } from "../../worker/index"

export * from "../../worker/entry"

type PreviewEnv = {
  ASSETS?: { fetch(request: Request): Promise<Response> }
  PREVIEW_VERSION?: { id: string }
  PREVIEW_HEAD_SHA?: string
}

const pool = poolAddress.toBase58()
const index: IndexStatus = {
  indexedSlot: null,
  indexedAt: null,
  ageMs: null,
  backlog: 0,
  scanning: false,
  historyError: null,
  lastError: null,
  lastErrorAt: null,
  running: false,
  pool: null,
}
const empty = { pool, index, items: [], page: 1, pages: 1, total: 0 }
const inventory: Inventory = {
  ...empty,
  counts: { size: inventorySize, indexed: 0, minted: 0, inEscrow: 0, claimed: 0 },
}
const events: Events = empty

export default {
  async fetch(
    request: Request,
    env: PreviewEnv,
    context: { waitUntil(task: Promise<unknown>): void },
  ) {
    const { pathname } = new URL(request.url)
    if (request.method !== "GET" && request.method !== "HEAD") {
      return json({ error: "PR previews are read-only." }, 405)
    }
    if (pathname === "/__pr-preview")
      return json({
        sha: env.PREVIEW_HEAD_SHA ?? null,
        version: env.PREVIEW_VERSION?.id ?? null,
      })
    if (pathname === "/api/inventory") return json(inventory)
    if (pathname === "/api/events") return json(events)
    const serial = Number(/^\/api\/assets\/(\d{1,3})$/.exec(pathname)?.[1])
    if (serial >= 1 && serial <= inventorySize) {
      return json({
        pool,
        index,
        asset: { id: assetAddress(serial).toBase58(), serial, indexed: false, minted: false },
        history: [],
      } satisfies Detail)
    }
    if (pathname.startsWith("/api/") && pathname !== "/api/pay/config") {
      return json({ error: "This API is disabled in PR previews." }, 404)
    }
    const response = await application.fetch(request, { ASSETS: env.ASSETS }, context)
    if (!response.headers.get("Content-Type")?.includes("text/html")) return response
    const page = new Response(response.body, response)
    page.headers.set("X-Robots-Tag", "noindex")
    page.headers.set("Content-Security-Policy", "connect-src 'self'; form-action 'none'")
    return page
  },
}
