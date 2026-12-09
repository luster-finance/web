import type { ReactNode } from "react"

import "../style.css"

export const metadata = {
  title: "無料コインガチャ | Luster",
  description:
    "架空コインの在庫から、1回につき丸ごと1枚を無料で引けるLusterのコインガチャ（Solana Devnet）です。",
  icons: { icon: "/favicon.svg" },
}
export const viewport = { themeColor: "#f6f4ee" }
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="ja">
      <body>
        <a className="skip" href="#content">
          本文へ移動
        </a>
        {children}
        <noscript>ガチャを表示するには JavaScript を有効にしてください。</noscript>
      </body>
    </html>
  )
}
