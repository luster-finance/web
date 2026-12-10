"use client"
import { useEffect } from "react"

import { mountWalletControls } from "#wallet-controls"

import type { PageId } from "./routes"
export function LiveControls({ page }: { page: PageId | null }) {
  useEffect(() => mountWalletControls(page), [page])
  return null
}
