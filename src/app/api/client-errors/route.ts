import { env } from "cloudflare:workers"

import { ingest } from "../../../../worker/client-errors"

export function POST(request: Request) {
  return ingest(request, env.CLIENT_ERROR_MAPS, (report) => console.log(report), env)
}
