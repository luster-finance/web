# Coin sheet

Each coin opens as a sheet on Market (`/?coin=NN`) and as its own page (`/coins/NN`), with the coin image, tier, holder, gacha value, a price chart with 7D / 30D / All, and Details, Proof and Activity tabs.

## Sub-features

- `coin-deeplink` opens the sheet from `/?coin=NN` and the retired address redirects there.
- `coin-chart` switches ranges and reads out the latest price.
- `coin-tabs` shows Details, Proof and Activity.
- `coin-draw` sends a signed-out visitor from the coin to Privy on `/`.

## How to get to it (user POV)

- Choose a coin in the prize pool or on `/market`.
- Open a shared `/coins/NN` link.

## Driving it with verify.ts

Preconditions:

- Baseline preview is healthy and signed out.

- **Coin page, chart, tabs, draw link.** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts drive routes.spec.ts -g "Market shows the prize pool, the odds, the struck price and one draw action" --label coin-page`. The chart label reads `Price history, 30D: latest …`, then `7D`; the Proof tab shows `Prize pool`; `Draw now` returns to `/` with Privy open.
- **Deep links.** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts drive routes.spec.ts -g "deep links open the coin sheet and the token ticket on Market" --label coin-deeplink`.
- **Look.** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts look '/?coin=62&lang=en' --width 390`. The sheet is open and `badResponses` is empty.

## Gotchas

- `/?pay=1` still opens the token ticket sheet by address, but no control on the page opens it since PR #41. Do not report its absence from the panel as a bug.
- Chart prices are generated demo data, labelled `Demo data, not real sales`.
