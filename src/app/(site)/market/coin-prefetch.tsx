"use client"
import { useRouter } from "next/navigation"
import { useEffect } from "react"

import { whenIdle } from "../../../idle"

export function CoinPrefetch() {
  const router = useRouter()
  useEffect(() => {
    const full = { kind: "full" } as Parameters<typeof router.prefetch>[1]
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const link = entry.target
          if (entry.intersectionRatio < 0.5 || !(link instanceof HTMLAnchorElement)) continue
          router.prefetch(link.pathname + link.search, full)
          observer.unobserve(link)
        }
      },
      { threshold: 0.5 },
    )
    const observe = () => {
      for (const card of document.querySelectorAll(".market-catalog a.prize"))
        observer.observe(card)
    }
    const cancel = whenIdle(observe)
    document.addEventListener("luster-display", observe)
    return () => {
      cancel()
      observer.disconnect()
      document.removeEventListener("luster-display", observe)
    }
  }, [router])
  return null
}
