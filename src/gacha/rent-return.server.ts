import { env } from "cloudflare:workers"
import { headers } from "next/headers"

import { showRentReturn } from "../../worker/env"

export async function requestRentReturn() {
  if (import.meta.env.MODE === "pr-preview")
    return (await headers()).get("x-luster-preview-rent-return") === "1"
  return showRentReturn(env)
}
