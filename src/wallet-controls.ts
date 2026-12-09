import { coins } from "./catalog"
import type { ShopPageProps } from "./shop-page"
export function mountWalletControls({
  path,
  cluster,
  series,
  suffix,
}: ShopPageProps & { suffix: string }) {
  let active = true
  let dispose: (() => void) | undefined
  const href = (p: string) => p + suffix,
    isV2 = series === "v2"
  const slot = (id: string) => document.getElementById(id)
  if (path === "/pay") {
    const machine = slot("machine"),
      mine = slot("mine")
    if (!machine || !mine) return
    const slots = { machine, mine }
    slots.machine.textContent = "読み込み中…"
    if (cluster !== "devnet")
      slots.machine.textContent = "有料の券は Solana Devnet で開いてください。"
    else
      import("./live-paid.ts")
        .then((m) => {
          if (active) dispose = m.mountLivePaid(cluster, slots)
        })
        .catch((error) => {
          console.error(error)
          slots.machine.textContent =
            "券の機能を読み込めませんでした。ページを再読み込みしてください。"
        })
  } else if (["/", "/shop", "/demo", ...coins.map((c) => "/shop/" + c.id)].includes(path)) {
    const slots = {
      href,
      machine: slot("machine"),
      mine: slot("mine"),
      lineup: slot("lineup"),
      ledger: slot("ledger"),
      coin: slot("coin-left"),
    }
    if (slots.machine) slots.machine.textContent = "読み込み中…"
    const live = isV2
      ? import("./live-nft.ts").then((m) => m.mountLiveNft)
      : import("./live.ts").then((m) => m.mountLive)
    live
      .then((mount) => {
        if (active) dispose = mount(cluster, slots)
      })
      .catch(() => {
        const target = slots.machine ?? slots.ledger ?? slots.coin
        if (target)
          target.textContent = "ガチャ機能を読み込めませんでした。ページを再読み込みしてください。"
      })
  }
  return () => {
    active = false
    dispose?.()
  }
}
