import { clusters } from "./catalog"
import { mountPrivy, onSession, signIn } from "./privy"
import type { PageId } from "./routes"
import { h, short } from "./ui"

// Fills the server-rendered page: the account button in the header, then the page's own module.
export function mountWalletControls(page: PageId | null) {
  mountPrivy(clusters.devnet.rpc)
  const account = document.querySelector(".account")
  const unsubscribe =
    account &&
    onSession((s) => {
      if (!s.ready) return account.replaceChildren(h("span", { className: "sk sk-pill" }))
      if (!s.authenticated)
        return account.replaceChildren(
          h(
            "button",
            {
              type: "button",
              className: "btn btn-secondary small",
              onclick: () => signIn().catch(() => {}),
            },
            "Sign in",
          ),
        )
      account.replaceChildren(
        h(
          "a",
          { className: "btn btn-secondary small", href: "/profile", ariaLabel: "Your profile" },
          h("span", { className: "dot-ok", ariaHidden: "true" }),
          s.wallet
            ? [
                h("span", { className: "data wallet-full" }, short(s.wallet.address)),
                h(
                  "span",
                  { className: "data wallet-short" },
                  s.wallet.address.slice(0, 3) + "…" + s.wallet.address.slice(-3),
                ),
              ]
            : h("span", {}, "Signed in"),
        ),
      )
    })

  const load =
    page === "market"
      ? import("./edition/market")
      : page === "profile"
        ? import("./edition/profile")
        : null
  load
    ?.then((m) => m.default())
    .catch((error) => {
      console.error(error)
      document
        .getElementById("content")
        ?.prepend(
          h(
            "p",
            { className: "notice error", role: "alert" },
            "This page could not load. Reload it; the site may be updating.",
          ),
        )
    })
  return () => {
    unsubscribe?.()
  }
}
