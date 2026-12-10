import { frameDocument } from "../../../analytics/document"
import bootstrap from "../../../analytics/frame.ts?worker&url"

export function GET() {
  return frameDocument("https://testnet.luster.finance", bootstrap)
}
