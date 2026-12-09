import { coins, clusters } from "./catalog"
import { mountPrivy, onSession, signIn, signOut } from "./privy"
import { pageTitle, type ShopPageProps } from "./routes"
import { h, short } from "./ui"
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
  mountPrivy(clusters.devnet.rpc)
  document.title = pageTitle(path, series) + " · Luster Devnet"
  const header = document.querySelector(".site-header")
  const scroll = () => header?.classList.toggle("scrolled", scrollY > 8)
  addEventListener("scroll", scroll, { passive: true })
  const account = document.querySelector(".account")
  const unsubscribe =
    account &&
    onSession((s) => {
      if (!s.ready)
        return account.replaceChildren(h("span", { className: "label-status" }, "LOADING…"))
      if (!s.authenticated)
        return account.replaceChildren(
          h(
            "button",
            {
              type: "button",
              className: "btn-secondary small",
              onclick: () => signIn().catch(() => {}),
            },
            "Sign in",
          ),
        )
      account.replaceChildren(
        h(
          "details",
          { className: "menu" },
          h(
            "summary",
            { ariaLabel: "Account menu" },
            h("span", { className: "dot-ok", ariaHidden: "true" }),
            s.wallet ? short(s.wallet.address) : "Signed in",
          ),
          h(
            "div",
            { className: "menu-panel" },
            h(
              "p",
              { className: "label-status" },
              s.user?.method === "injected" ? "DIRECT WALLET · NOT PRIVY" : "SIGNED IN WITH PRIVY",
            ),
            s.user?.email ? h("p", {}, s.user.email) : "",
            s.wallet
              ? h(
                  "p",
                  {},
                  h("code", {}, s.wallet.address),
                  h("br"),
                  h("small", {}, s.wallet.label + " · Devnet"),
                )
              : h("p", {}, "Creating your Solana wallet…"),
            h("a", { href: "/portfolio" }, "Portfolio"),
            h(
              "button",
              { type: "button", className: "btn-secondary small", onclick: () => signOut() },
              "Sign out",
            ),
          ),
        ),
      )
    })

  if (path === "/pay") {
    const machine = slot("machine"),
      mine = slot("mine")
    if (!machine || !mine) return
    const slots = { machine, mine }
    slots.machine.textContent = "Loading…"
    if (cluster !== "devnet") slots.machine.textContent = "Open paid tickets on Solana Devnet."
    else
      import("./live-paid.ts")
        .then((m) => {
          if (active) dispose = m.mountLivePaid(cluster, slots)
        })
        .catch((error) => {
          console.error(error)
          slots.machine.textContent = "The ticket could not load. Reload the page."
        })
  } else if (["/shop", "/demo", ...coins.map((c) => "/shop/" + c.id)].includes(path)) {
    const slots = {
      href,
      machine: slot("machine"),
      mine: slot("mine"),
      lineup: slot("lineup"),
      ledger: slot("ledger"),
      coin: slot("coin-left"),
    }
    if (slots.machine) slots.machine.textContent = "Loading…"
    const live = isV2
      ? import("./live-nft.ts").then((m) => m.mountLiveNft)
      : import("./live.ts").then((m) => m.mountLive)
    live
      .then((mount) => {
        if (active) dispose = mount(cluster, slots)
      })
      .catch(() => {
        const target = slots.machine ?? slots.ledger ?? slots.coin
        if (target) target.textContent = "The draw could not load. Reload the page."
      })
  } else {
    const main = slot("edition-content") ?? slot("content")
    const pages: Record<string, () => Promise<{ default: (main: HTMLElement) => unknown }>> = {
      "/": () => import("./edition/home"),
      "/draw": () => import("./edition/draw"),
      "/coins": () => import("./edition/gallery"),
      "/portfolio": () => import("./edition/portfolio"),
      "/activity": () => import("./edition/activity"),
    }
    const serial = /^\/coins\/(\d{1,3})$/.exec(path)?.[1]
    if (main) {
      const show = async () => {
        if (serial) {
          const m = await import("./edition/coin")
          if (active) m.default(main, { serial: Number(serial) })
        } else if (pages[path]) {
          const m = await pages[path]()
          if (active) await m.default(main)
        }
      }
      show().catch((error) => {
        console.error(error)
        if (active)
          main.replaceChildren(
            h(
              "div",
              { className: "empty" },
              h("h1", {}, "This page could not load"),
              h("p", {}, "Reload the page. If it keeps failing, the site may be updating."),
            ),
          )
      })
    }
  }
  return () => {
    unsubscribe?.()
    removeEventListener("scroll", scroll)
    active = false
    dispose?.()
  }
}
