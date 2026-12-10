// The trade dialogs (./trade-sheet.ts), loaded when one is first opened: pages that only show coins do not
// download them.
import type { ListingView, OfferView } from "../market/types"
import type { TradeView } from "./trade-sheet.ts"

export type { TradeView }
const sheets = () => import("./trade-sheet.ts")

export const openBuy = (view: TradeView, listing: ListingView) =>
  void sheets().then((m) => m.openBuy(view, listing))
export const openList = (view: TradeView, asset: string, existing?: ListingView | null) =>
  void sheets().then((m) => m.openList(view, asset, existing))
export const openDelist = (view: TradeView, listing: ListingView) =>
  void sheets().then((m) => m.openDelist(view, listing))
export const openOffer = (view: TradeView, asset: string, listing?: ListingView | null) =>
  void sheets().then((m) => m.openOffer(view, asset, listing))
export const openCancel = (view: TradeView, offer: OfferView) =>
  void sheets().then((m) => m.openCancel(view, offer))
export const openAccept = (view: TradeView, offer: OfferView, listing: ListingView | null) =>
  void sheets().then((m) => m.openAccept(view, offer, listing))
