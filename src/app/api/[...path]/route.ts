import { env } from "cloudflare:workers"

import { handleApi } from "../../../../worker/index"

function handle(request: Request) {
  return handleApi(request, env)
}
export {
  handle as GET,
  handle as POST,
  handle as PUT,
  handle as PATCH,
  handle as DELETE,
  handle as HEAD,
  handle as OPTIONS,
}
