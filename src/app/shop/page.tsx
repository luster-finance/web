import { shopRoute, metadataFor, type Query } from "../../shop-route"
export const metadata = metadataFor("/shop")
export default function Page({ searchParams }: { searchParams: Query }) {
  return shopRoute("/shop", searchParams)
}
