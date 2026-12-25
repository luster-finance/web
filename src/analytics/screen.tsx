"use client"
import { useEffect } from "react"

import { bindAnalytics, view } from "./browser"
import { openChannel } from "./channel"
import { isolatedOrigin, type Screen } from "./events"

export function Analytics() {
  useEffect(() => {
    if (navigator.webdriver) return
    const config = document.querySelector<HTMLMetaElement>('meta[name="luster-ga4"]')
    const origin = isolatedOrigin(config?.dataset.frame)
    if (!origin || origin === location.origin) return
    return bindAnalytics(config?.content, (id) => openChannel(id, origin))
  }, [])
  return null
}
export function AnalyticsScreen({ screen, path }: { screen: Screen | null; path?: string | null }) {
  useEffect(() => view(screen, path), [screen, path])
  return screen ? <span hidden data-analytics-screen={screen} data-analytics-path={path} /> : null
}
