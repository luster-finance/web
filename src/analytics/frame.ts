// Runs only in the opaque, sandboxed frame. Its document has a fixed URL and an empty referrer.
import { payload, screens, validId } from "./events"

declare global {
  interface Window {
    dataLayer?: IArguments[]
  }
}
window.addEventListener("message", function connect(event) {
  if (
    event.source !== parent ||
    parent === window ||
    event.origin !== location.origin ||
    location.search ||
    location.hash ||
    document.referrer ||
    !validId(event.data) ||
    !event.ports[0]
  )
    return
  window.removeEventListener("message", connect)
  // Chromium throws on cookie reads in an opaque origin. Give the tag a permanently empty,
  // frame-local cookie view; writes are discarded and no site cookie is ever accessible.
  Object.defineProperty(document, "cookie", { get: () => "", set: () => {} })
  const id = event.data
  const port = event.ports[0]
  const layer = (window.dataLayer = [] as IArguments[])
  function gtag(..._args: unknown[]) {
    layer.push(arguments)
  }
  let loaded = false
  port.onmessage = ({ data }) => {
    if (
      !data ||
      !Object.hasOwn(screens, data.screen) ||
      typeof data.name !== "string" ||
      !data.params
    )
      return
    const params = payload(data.name, data.params)
    if (!params) return
    const screen = data.screen as keyof typeof screens
    const context = {
      page_location: "https://testnet.luster.finance" + screens[screen],
      page_title: { market: "Market", profile: "Profile", trade_demo: "Trade demo" }[screen],
      page_referrer: "https://testnet.luster.finance/",
    }
    if (!loaded) {
      loaded = true
      gtag("consent", "default", {
        analytics_storage: "denied",
        ad_storage: "denied",
        ad_user_data: "denied",
        ad_personalization: "denied",
      })
      gtag("js", new Date())
      gtag("config", id, {
        ...context,
        send_page_view: false,
        allow_google_signals: false,
        allow_ad_personalization_signals: false,
        ignore_referrer: true,
        allow_enhanced_conversions: false,
      })
      const tag = document.createElement("script")
      tag.async = true
      tag.crossOrigin = "anonymous"
      tag.referrerPolicy = "no-referrer"
      tag.src = "https://www.googletagmanager.com/gtag/js?id=" + id
      document.head.append(tag)
    }
    gtag("set", context)
    gtag("event", data.name, { ...context, ...params, send_to: id })
  }
})
