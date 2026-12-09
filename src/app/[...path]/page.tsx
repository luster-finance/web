import { metadataFor, shopRoute, type Query } from "../../shop-route"
type Props = { params: Promise<{ path: string[] }>; searchParams: Query }
async function pathname(params: Props["params"]) {
  return "/" + (await params).path.join("/")
}
export async function generateMetadata({ params }: Props) {
  return metadataFor(await pathname(params))
}
export default async function Page({ params, searchParams }: Props) {
  return shopRoute(await pathname(params), searchParams)
}
