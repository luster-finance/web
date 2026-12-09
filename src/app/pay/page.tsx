import { shopRoute, metadataFor, type Query } from "../../shop-route"
export const metadata = metadataFor("/pay")
export default function Page({ searchParams }: { searchParams: Query }) {
  return shopRoute("/pay", searchParams)
}
