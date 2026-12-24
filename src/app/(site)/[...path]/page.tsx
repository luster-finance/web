import { notFound } from "next/navigation"

import { metadataFor } from "../../../routes"

// Any address that is neither a page nor a retired page (those redirect in src/proxy.ts).
export const metadata = metadataFor(null)
export default function Page() {
  notFound()
}
