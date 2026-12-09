import type { ReactNode } from "react"

import "../style.css"

export const metadata = {
  title: "Luster · Devnet demo",
  description:
    "Draw one of 100 pre-minted fictional coins on Solana Devnet. Each draw transfers an original Metaplex Core asset out of escrow, picked by ORAO verifiable randomness.",
  openGraph: {
    title: "Luster · One coin per draw (Devnet demo)",
    description:
      "100 fictional coins, pre-minted on Solana Devnet. Sign in with Privy and draw one with test tokens.",
    images: ["https://testnet.luster.finance/inventory/v3/images/owl.webp"],
  },
  icons: {
    icon: [
      { url: "/brand/favicon.svg", type: "image/svg+xml" },
      { url: "/brand/favicon-32.png", sizes: "32x32" },
    ],
    apple: "/brand/apple-touch-icon.png",
  },
}
export const viewport = { viewportFit: "cover", themeColor: "#f6f4ee" }
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a className="skip" href="#content">
          Skip to content
        </a>
        {children}
        <noscript>This demo needs JavaScript.</noscript>
      </body>
    </html>
  )
}
