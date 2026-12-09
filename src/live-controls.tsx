"use client"
import { useEffect } from "react"

import { mountWalletControls } from "#wallet-controls"

import type { ShopPageProps } from "./shop-page"
export function LiveControls({
  path,
  cluster,
  series,
  suffix,
}: ShopPageProps & { suffix: string }) {
  useEffect(
    () => mountWalletControls({ path, cluster, series, suffix }),
    [path, cluster, series, suffix],
  )
  return null
}
