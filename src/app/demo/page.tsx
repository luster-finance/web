import { shopRoute, metadataFor, querySeries, type Query } from "../../shop-route"
export async function generateMetadata({ searchParams }: { searchParams: Query }) {
  return metadataFor("/demo", querySeries(await searchParams))
}
export default function Page({ searchParams }: { searchParams: Query }) {
  return shopRoute("/demo", searchParams)
}
