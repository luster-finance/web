# Final design refinements

Both production builds used the same two local wallets, validator ledger, and coin serials for the [before](before.txt) and [after](after.txt) comparisons. The prior UI is `d4a36cc`. The revised dialogs and Profile are `c9693a9`. The mobile floor spacing was subsequently verified at `355b27d`. [52 original PNG screenshots at native resolution](original-captures.zip)

| View                              | Before                                                                                                             | After                                                                                                                                                                                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Buy fees](fees.webp)             | The open control was an arrow with a 20 px hit target.                                                             | The visible “Hide fees” target is 36 px high at 1440 px and 44 px at 390 px. Fee and royalty are separated, with the network fee stated separately. Pressing Space or Enter keeps heights at 281 px and purchase-button y at 560.5 px (desktop) or 768 px (phone) in both states. |
| [Receipt](receipt.webp)           | Buy's two-line heading overlapped the close button's vertical range by 13.75 px on desktop and 17.75 px on mobile. | The title and confirmation sit together with an 8 px gap. For the paired Buy, the title starts 10.75 px below the close button at both widths, and the primary button stays put. All five transaction completions passed the overlap check.                                       |
| [Profile](profile.webp)           | At 390 px the first card had 147 px for its name and date, which needed 182 px and 173 px respectively.            | The name wraps with its serial. The date uses “Dec 10, 17:44” with the full local date in its tooltip. The same card fits in 147 px, and the grid retains two columns.                                                                                                            |
| [Empty listing](empty-price.webp) | “Total” and a fee placeholder remained after the quote had loaded.                                                 | The loaded form shows “You receive —” and the chain's actual “Marketplace fee 2.5%”. It enables submission only for a valid positive price.                                                                                                                                       |
| [Long title](title.webp)          | The serial floated on the first line beside a wrapping name.                                                       | Dragon Rider #69 keeps the final word and serial on the same baseline. Both viewport checks measure the last word and the serial.                                                                                                                                                 |

The Market floor also fits on one line. At 390 px, the 12.3K SOL chip is 17 px tall and clears the tier label by 7.75 px. The indexer records a price change's identity and order but omits its historical amount, so Activity keeps the event label. Machine values remain “Not set” until published.

## Local checks at d174b57

- `bun run check` passed 116 tests and the prospective merge against web main `9210fd7` passed 117. The application build and Wrangler production dry-run passed with trading off.
- [All 18 Market tests](market.txt) passed against an isolated Agave 4.4.2 validator and indexer. The two programs were rebuilt in a private scratch copy of contracts main `95efe01`. The ten confirmed-to-DOM updates had a median of 277 ms and a maximum of 781 ms. Trading-on CLS peaked at 0.0002.
- [All 13 flags-off route tests](routes.txt) passed. Recorded layout shift was 0.0000 on both pages and the detail sheet at both widths.
- Default mobile Lighthouse 12.8.2 on the loopback HTTPS/HTTP2 gzip production build scored **98, 99, 99** on Market and **99, 100, 99** on Profile. All other categories scored 100 and CLS was zero. [Six complete reports](lighthouse.zip)
- During fixture setup a cached contracts worktree disappeared. The previous fixture then read the public ORAO binary from Devnet once. No wallet signed or submitted anything there. The fixture now requires pinned binaries locally and verifies their hashes before starting.

## Review follow-up at 7947b43

The Design Lead accepted the trading UI at `d174b57`. The follow-up retains “You receive —” with an empty price, removes the trailing dash after the fee rate, and adds a separator between Buy's fee rate and the SOL amount. [Before and after at both widths](fee-labels.webp)

| Detail chart reached from a Market card                                     | What the API and page showed                                                                                                                                                                                                                |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [1440 px comparison](chart-1440.webp) · [390 px comparison](chart-390.webp) | The selected serial's settled SOL sales supply this chart. The default range is 30D. 7D and All are selectable. A listing or open offer supplies no sale point.                                                                             |
| Pellos Owl #05                                                              | One 500,000,000-lamport sale gave a flat 0.5 SOL history. After a second local purchase at 750,000,000 lamports, the same endpoint returned two sales. The page showed 0.75 SOL, +50%, a step line and a 0.5–0.75 SOL range.                |
| Esmerda Twin Pillars #38                                                    | At capture time the coin endpoint returned HTTP 200 and zero sales. The frame remained visible with “The first sale starts the chart.”                                                                                                      |
| Failed read                                                                 | A Playwright override returned HTTP 503 only for the selected coin's market read. The first load displayed “Price history unavailable.” and a retry action. Removing the override and pressing “Try again” restored the real 0.5 SOL chart. |
| Bounds                                                                      | The rendered figure was 482.2 × 236 px on desktop and 358 × 236 px on mobile. The phone capture scrolls the figure into view. Native captures include the full viewport.                                                                    |

[Native screenshots and the two-sale API results](chart-captures.zip) · [Test logs, build, isolation readback and six Lighthouse JSON reports](technical-checks.zip)

- The complete check passed 119 tests in 15 files. The prospective merge with web main `9210fd7` passed 120. Agave 4.4.2 and the indexer ran on loopback using contracts main `95efe01`. The complete Market suite passed 21/21 with no retries. An additional signed purchase exercised the two-sale chart at both widths.
- Ten confirmed updates reached another visitor's DOM with 281 ms median and 782 ms maximum. In Chromium, a real HTTP stream emitted an ID before disconnecting. After the indexer persisted an intervening listing, the Worker received the browser's Last-Event-ID and replayed it.
- With an empty isolated D1 directory, both RPC overrides on loopback, no indexer, and the marketplace flag off, routes passed 13/13. CLS peaked at 0.0002 across both modes and widths. Local mobile Lighthouse 12.8.2 over HTTPS/HTTP2 with gzip scored **99/100/99** on both Market and Profile. Lighthouse CLS was 0.0000511 on Market and zero on Profile.
- Native dialog suspension survived an immediately rejected signer in Chromium, then one user dismissal ran cleanup exactly once. Localnet confirmed exact ordinary, paused and expired escrow refunds, buyer/seller fee reconfirmation, successful settlement after a lost RPC response, and the indexed settlement transaction lookup.
- Prior flags-off previews used the default Devnet RPC for D1 background reads (observed D1 slot 531493211). Those runs are excluded from the follow-up measurements. The earlier fixture also read the public ORAO program binary once. All signing and settlement used disposable localnet wallets. The corrected setup pins the browser and Worker RPC to loopback and reads the external programs from hash-verified local files.

## Price-history retry in the coin sheet

Market → Dolphin Nymph → Eudora Dolphin Nymph #56. The same local validator, buyer, 0.5 SOL sale and one outstanding offer supplied all four captures. Playwright returned HTTP 503 for this serial’s market read. The separate asset read continued to return its holder and activity. The images show the entire viewport; on mobile, the sheet was scrolled to include the tabs.

| Viewport   | Market read returns 503                                | After pressing Try again                                    |
| ---------- | ------------------------------------------------------ | ----------------------------------------------------------- |
| 1440 × 900 | [Desktop failure](chart-recovery/chart-1440-error.png) | [Desktop recovery](chart-recovery/chart-1440-recovered.png) |
| 390 × 844  | [Phone failure](chart-recovery/chart-390-error.png)    | [Phone recovery](chart-recovery/chart-390-recovered.png)    |

Positions below are CSS pixels from the viewport’s top left (x, y). The regression compares the full rectangles, including width and height, before and after the retry. All matched exactly, including when the Offers count appeared.

| Viewport | Price row                   | List for sale               | Chart origin and size          | Offers / Proof / Activity tab origins                        |
| -------- | --------------------------- | --------------------------- | ------------------------------ | ------------------------------------------------------------ |
| 1440 px  | (693.812, 182) · 44 px high | (693.812, 242) · 48 px high | (693.812, 310) · 482.188 × 236 | (759.703, 566) / (867.703, 566) / (923.422, 566)             |
| 390 px   | (16, 191.531) · 44 px high  | (16, 251.531) · 48 px high  | (16, 319.531) · 358 × 236      | (81.8906, 575.531) / (189.891, 575.531) / (245.609, 575.531) |

The old failure collapsed the price row to 0 px. In the revised sheet the unknown price reads “—”, the market-dependent controls are disabled, and the 236 px chart contains a single retry action. The retry restored the last sale to **0.5 SOL** and enabled List for sale and Offers. Draw for a chance remained usable for an asset confirmed to be in the pool. A separate failed asset lookup retained its own error and retry.
