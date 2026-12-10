"use client"
import { useEffect } from "react"

import { bindConsent, view } from "./browser"
import { openChannel } from "./channel"
import { analyticsConsent } from "./consent"
import { isolatedOrigin, type Screen } from "./events"

export function AnalyticsConsent() {
  useEffect(() => {
    const config = document.querySelector<HTMLMetaElement>('meta[name="luster-ga4"]')
    const origin = isolatedOrigin(config?.dataset.frame)
    if (!origin || origin === location.origin) return
    return bindConsent(config?.content, analyticsConsent, (id) => openChannel(id, origin))
  }, [])
  return null
}
export function AnalyticsScreen({ screen }: { screen: Screen | null }) {
  useEffect(() => view(screen), [screen])
  return screen ? <span hidden data-analytics-screen={screen} /> : null
}
