# Item 240 · V3 release evidence

The candidate adds a tab-local trade demo to the deployed draw. The before build is `8857e596da5ccab43a993b133dc9946edf6dfb2e`. The after build and the [isolated preview](https://196bcda7-luster-testnet-pr11.yamadaasuma.workers.dev/?lang=ja) both use `86e6ed220df654676e0d5504cb437d3b49182984`. Captured on 11 December 2026 JST with headless Chromium. Images and logs are on a separate evidence branch.

## Latest candidate cc0aa21

After review, the only runtime change from 86e6ed2 is a complete localized wallet setup sentence. The payment logic and Worker are byte-identical. At 360 px the healthy local quote now names Solana Devnet and Phantom, Solflare and Backpack in Japanese. SOL and USDC returned HTTP 200 with the same amounts as before, and console errors and unhandled exceptions were zero. [Before and after](wallet-hint/compare.webp) · [Local quote and console](wallet-hint/after.json) · [Updated fixed preview](https://26cf81c1-luster-testnet-pr11.yamadaasuma.workers.dev/?lang=ja).

All routes and sale actions were visited again on this exact preview. The new body text, console and navigation records are available at [360 px](release-cc0aa21/pages-360.json), [390 px](release-cc0aa21/pages-390.json) and [1440 px](release-cc0aa21/pages-1440.json), with [all matching screenshots](release-cc0aa21). The tables below document the previously reviewed 86e6ed2 and the published baseline.

## Compare the builds

Left is before, right is after. Full-size frames are in [before](before), [after](after) and [preview](preview). The Market entry was absent on the deployed build and visiting its future address displayed the missing-page screen.

| View | 360 px | 390 px | 1440 px |
| --- | --- | --- | --- |
| Market entry | [Compare](compare/entry-360.webp) | [Compare](compare/entry-390.webp) | [Compare](compare/entry-1440.webp) |
| Market page | [Compare](compare/market-360.webp) | [Compare](compare/market-390.webp) | [Compare](compare/market-1440.webp) |
| Trade demo | [Compare](compare/demo-360.webp) | [Compare](compare/demo-390.webp) | [Compare](compare/demo-1440.webp) |
| Navigation | [Compare](compare/nav-360.webp) | [Compare](compare/nav-390.webp) | [Compare](compare/nav-1440.webp) |
| Coin 79 | [Compare](compare/coin-360.webp) | [Compare](compare/coin-390.webp) | [Compare](compare/coin-1440.webp) |
| Chart periods | [Compare](compare/periods-360.webp) | [Compare](compare/periods-390.webp) | [Compare](compare/periods-1440.webp) |
| Wallet select fixture | [Compare](compare/select-fixture-360.webp) | [Compare](compare/select-fixture-390.webp) | [Compare](compare/select-fixture-1440.webp) |
| Profile | [Compare](compare/profile-360.webp) | [Compare](compare/profile-390.webp) | [Compare](compare/profile-1440.webp) |

## Reproduce the sale

Open the Market demo link, list Rialva Mandorla Ducat #79 as Mira at 0.375 demo SOL, switch to Noor, review the price and buy. The owner changes to Noor, the chart gains a third price point and history grows from two sample sales to three rows. The new state survives reload. A fresh visitor starts with the original two rows. Opening Profile still shows the signed-out account. The automated test covers the journey in four languages at each width, checks exact integer amounts, and rejects API calls and off-origin requests during the demo.

| View | 360 px | 390 px | 1440 px |
| --- | --- | --- | --- |
| Listing confirmation | [View](preview/list-360.webp) | [View](preview/list-390.webp) | [View](preview/list-1440.webp) |
| Active listing | [View](preview/listed-360.webp) | [View](preview/listed-390.webp) | [View](preview/listed-1440.webp) |
| Purchase confirmation | [View](preview/buy-360.webp) | [View](preview/buy-390.webp) | [View](preview/buy-1440.webp) |
| Ownership, chart and history after reload | [View](preview/sold-360.webp) | [View](preview/sold-390.webp) | [View](preview/sold-1440.webp) |
| Draw rules | [View](preview/draw-360.webp) | [View](preview/draw-390.webp) | [View](preview/draw-1440.webp) |
| Token ticket | [View](preview/pay-360.webp) | [View](preview/pay-390.webp) | [View](preview/pay-1440.webp) |

## Page text, console and destinations

Each JSON file records rendered body text, visible links and targets, navigation URLs, browser console messages, uncaught exceptions, HTTP errors and geometry for each page and sheet. Routes include Market, the draw rules, coin 79 via the published /coins/79 redirect, chart, Proof, Activity, token ticket, demo listing and purchase, and Profile. The controls image uses the wallet select markup mounted locally by the #19 regression test. The standalone demo uses its seeded sample book. Ordinary Market and coin screenshots use the V3 index as returned during the run.

| Build | 360 px | 390 px | 1440 px |
| --- | --- | --- | --- |
| before | [Read](before/pages-360.json) | [Read](before/pages-390.json) | [Read](before/pages-1440.json) |
| after | [Read](after/pages-360.json) | [Read](after/pages-390.json) | [Read](after/pages-1440.json) |
| preview | [Read](preview/pages-360.json) | [Read](preview/pages-390.json) | [Read](preview/pages-1440.json) |

The normal journeys produced zero uncaught exceptions. The unsigned ticket quote returned HTTP 503 and one resource console error per width on both local builds and on the keyless preview. The separate intentionally failed asset-request scenario also produced one HTTP 503 and one resource console error per width. The Market, normal coin, demo and Profile produced no console errors. No wallet signed a transaction or submitted a draw.

## Unavailable ownership and recorded activity

The first release candidate `a84cb8d` inserted disabled marketplace buttons when the index had not read the coin. The V3 Worker returns HTTP 200 with `asset.indexed=false` and `index.indexedAt=null` in this state. We started the built Worker with an empty local D1 and offline RPC, read its [real responses](conditions/unread-response.json), and replayed those responses on the two immutable preview URLs for a same-data comparison. The automated regression runs the built Worker with a fresh D1 and verifies the UI against its own response. Measurements wait for the data to replace the loading state.

| Comparison with first candidate | 360 px | 390 px | 1440 px |
| --- | --- | --- | --- |
| Unknown stock | [Compare](compare/inventory-360.webp) | [Compare](compare/inventory-390.webp) | [Compare](compare/inventory-1440.webp) |
| Coin 79 with unread ownership | [Compare](compare/unread-79-360.webp) | [Compare](compare/unread-79-390.webp) | [Compare](compare/unread-79-1440.webp) |
| Japanese event text | [Compare](compare/history-360.webp) | [Compare](compare/history-390.webp) | [Compare](compare/history-1440.webp) |

At all three widths the action container changed from 48 to 0 CSS pixels. The space between the bottom of the price element and the top of the chart container changed from 84 to 4 pixels. At 360 px the old value column ended at x=369, past the card edge at x=344. The new column ends at x=327. The issued coin’s actual creation at slot 531159634 is rendered as 賞品プールに発行. The E2E repeats that recorded event in English, Japanese, Simplified Chinese and Korean. [DOM and geometry](conditions/measurements.json) · [Recorded event](conditions/recorded-history.json)

## Release scope and commands

- Source comparison with the deployed SHA showed no changes to payment and draw Workers, transaction signing, the D1 schema, the draw client, issued inventory, or Wrangler config. The one Worker entry change adds the demo to the localized HTML path check.
- Matched each minted URI in the current production V3 index to its original numbered path. SHA-256 of every published response matched the before Worker, the candidate Worker and the checked-in JSON. [All 100 URIs and digests](metadata.json)
- `bun run check` passed format, lint, type checking and 85 unit tests. `bun run deploy:dry` packaged the Worker. `BASE_URL=http://127.0.0.1:8198 bun run test:e2e` passed 28 Chromium tests. [Unit results](unit.txt) · [E2E results](e2e.txt) · [Dry-run results](dry.txt)
- The candidate has a dedicated release base. A production rollout remains with the Tech Lead.
