"use client"
import { useEffect } from "react"
import { useRouter } from "vinext/shims/navigation"

import { whenIdle } from "../../../idle"

export function CoinPrefetch() {
  const router = useRouter()
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const link = entry.target
          if (entry.intersectionRatio < 0.5 || !(link instanceof HTMLAnchorElement)) continue
          router.prefetch(link.pathname + link.search, { kind: "full" })
          observer.unobserve(link)
        }
      },
      { threshold: 0.5 },
    )
    const observe = () => {
      for (const card of document.querySelectorAll(".market-catalog a.prize"))
        observer.observe(card)
    }
    let language = document.documentElement.lang
    let cancel = whenIdle(observe)
    const changeLanguage = () => {
      if (language === document.documentElement.lang) return
      language = document.documentElement.lang
      cancel()
      observer.disconnect()
      cancel = whenIdle(observe)
    }
    document.addEventListener("luster-display", changeLanguage)
    return () => {
      cancel()
      observer.disconnect()
      document.removeEventListener("luster-display", changeLanguage)
    }
  }, [router])
  return null
}
