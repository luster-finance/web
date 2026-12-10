"use client"
import { useEffect } from "react"

import { bindConsent, view } from "./browser"
import { openChannel } from "./channel"
import { analyticsConsent } from "./consent"
import type { Screen } from "./events"

export function AnalyticsConsent() {
  useEffect(() => {
    const id = document.querySelector<HTMLMetaElement>('meta[name="luster-ga4"]')?.content
    return bindConsent(id, analyticsConsent, openChannel)
  }, [])
  return null
}
export function AnalyticsScreen({ screen }: { screen: Screen | null }) {
  useEffect(() => view(screen), [screen])
  return screen ? <span hidden data-analytics-screen={screen} /> : null
}
