import { notFound } from "next/navigation"

// Any address that is neither a page nor a retired page (those redirect in src/proxy.ts).
export default function Page() {
  notFound()
}
