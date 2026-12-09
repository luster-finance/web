export const intros = {
  "/": {
    label: "LUSTER · EDITION V3 · SOLANA DEVNET",
    heading: "One coin per draw.",
    description:
      "100 fictional coins were minted in advance and placed in escrow. A draw hands you one of those original assets, picked by verifiable randomness. Sign in with Privy and try it with Devnet test tokens.",
  },
  "/draw": {
    label: "EDITION V3 · SOLANA DEVNET",
    heading: "Draw a coin",
    description:
      "100 coins were minted in advance and sit in an on-chain prize pool. Each draw moves one of them to your wallet, chosen by verifiable randomness.",
  },
  "/coins": {
    label: "EDITION V3 · SOLANA DEVNET",
    heading: "The gallery",
    description:
      "100 fictional coins, pre-minted as Metaplex Core assets. Each tile shows the asset’s on-chain owner and whether it is still in escrow, read from a live index of the collection.",
  },
  "/activity": {
    label: "ACTIVITY · EDITION V3",
    heading: "On-chain activity",
    description:
      "Every transaction the index has recorded for the escrow and the collection, newest first.",
  },
  "/portfolio": {
    label: "PORTFOLIO · EDITION V3",
    heading: "Your coins",
    description:
      "Every Edition V3 coin your wallet owns right now, according to the live index of the collection. Coins you received and later sent away do not appear here.",
  },
} as const
export function EditionIntro({ path }: { path: keyof typeof intros }) {
  const { label, heading, description } = intros[path]
  const home = path === "/"
  return (
    <section className={home ? "hero" : "intro"}>
      <div>
        <p className="eyebrow">{label}</p>
        <h1 className={home ? "display" : undefined}>{heading}</h1>
        <p className="lede">{description}</p>
        {home && (
          <div className="actions">
            <a className="btn-primary" href="/draw">
              Draw a coin
            </a>
            <a className="btn-secondary" href="/coins">
              Browse all 100
            </a>
          </div>
        )}
      </div>
      {home && (
        <div className="hero-coin">
          <img
            src="/inventory/v3/images/owl.webp"
            srcSet="/images/coins/owl-320.webp 320w, /images/coins/owl-480.webp 480w, /inventory/v3/images/owl.webp 600w"
            sizes="(max-width: 760px) 220px, 420px"
            alt="Illustrative photo of the fictional Owl coin"
            width="420"
            height="420"
            fetchPriority="high"
          />
        </div>
      )}
      {path === "/coins" && (
        <a className="btn-primary" href="/draw">
          Draw a coin
        </a>
      )}
    </section>
  )
}
export function hasIntro(path: string): path is keyof typeof intros {
  return Object.hasOwn(intros, path)
}
