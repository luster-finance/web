# LUS-113 review follow-up

[Latest fixed version and the Skip / Escape follow-up](skip-waiting.md)

The isolated Worker runs app commit `771dc923c66976584e920ad4594512e53b33e371` at version `af54cbff-b15f-43a1-8fc7-021f5a59786b`. Cloudflare reports the full commit as the version tag and lists a single `ASSETS` binding. [Fixed review index](https://af54cbff-luster-lus113-review.yamadaasuma.workers.dev/design-review) · [Design review findings](https://github.com/luster-finance/web/pull/57#issuecomment-7711504470)

| Fixture             | Direct preview                                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Grail               | [Open Pontia Dolphin Nymph](https://af54cbff-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-grail&lang=en)         |
| Rare                | [Open Tiberra Laureate](https://af54cbff-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-rare&lang=en)              |
| Scarce              | [Open Korvia Owl](https://af54cbff-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-scarce&lang=en)                  |
| Common              | [Open Costa Ornia Twin Pillars](https://af54cbff-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-common&lang=en)    |
| Slow receipt        | [Open and wait](https://af54cbff-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-slow&lang=en)                      |
| Failed receipt      | [Open in Japanese](https://af54cbff-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-failure&lang=ja)                |
| Unconfirmed receipt | [Open and continue the same draw](https://af54cbff-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-unknown&lang=ja) |

Both earlier device measurement URLs returned HTTP 200. The owner’s iPhone Safari and Android Chrome runs are pending. [Owner’s measurement URL](https://cff90db0-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-measure&lang=ja) · [First fixed measurement URL](https://69b83b28-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-measure&lang=ja) · [Latest fixed measurement URL](https://af54cbff-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-measure&lang=ja) · [Original transfer, gesture measurement and copy evidence](README.md)

## Particle comparison

Each image reads left to right from the rejected implementation to the approved prototype, then the fixed version. The upper row targets 400 ms after reveal begins. The lower row targets 800 ms. See the browser log for actual capture offsets and canvas bounds. Chromium runs at 1440 × 900 and DPR 2 for PC and emulates touch at 390 × 844 and DPR 3 for SP. The fixed particle canvas is capped at DPR 2. The shots illustrate a random burst, so particle coordinates differ between captures. [Approved prototype](https://luster-pr56-f3c49cb.yamadaasuma.workers.dev/) · [Rejected preview](https://cff90db0-luster-lus113-review.yamadaasuma.workers.dev/design-review)

| Rarity | PC                               | SP                               | Particle change                                      |
| ------ | -------------------------------- | -------------------------------- | ---------------------------------------------------- |
| Grail  | [Compare](review-pc-grail.webp)  | [Compare](review-sp-grail.webp)  | 60 gold particles radiate outward and leave trails   |
| Rare   | [Compare](review-pc-rare.webp)   | [Compare](review-sp-rare.webp)   | 25 gold particles radiate outward and leave trails   |
| Scarce | [Compare](review-pc-scarce.webp) | [Compare](review-sp-scarce.webp) | 8 stars appear around the coin with staggered starts |
| Common | [Compare](review-pc-common.webp) | [Compare](review-sp-common.webp) | 8 stars appear around the coin with staggered starts |

Gold lifetimes are 800–1,900 ms. Stars last 900–1,500 ms after their staggered start. The canvas schedules frames while particles are active. Synthetic frame intervals below are from the **reveal phase**, as distinct from the separate device capture of swipe intervals.

### Reveal frame intervals

Chromium recorded `requestAnimationFrame` while the reveal phase was visible, with the regression suites running on the same host. The target is about 16.67 ms per frame at 60 FPS. Each line covers one reveal. The long-frame count uses a 50 ms threshold. The canvas probes recorded peak counts of 60 and 25 gold particles and 8 stars for each of the two lower rarities, matching the approved reference.

| Viewport | Rarity | Samples | p50 (ms) | p95 (ms) | Max (ms) | ≥50 ms |
| -------- | ------ | ------: | -------: | -------: | -------: | -----: |
| PC 1440  | Grail  |      86 |    33.30 |    33.40 |    50.00 |      2 |
| PC 1440  | Rare   |     119 |    16.70 |    16.80 |    50.10 |      1 |
| PC 1440  | Scarce |     110 |    16.70 |    16.70 |    16.80 |      0 |
| PC 1440  | Common |     110 |    16.70 |    16.80 |    16.80 |      0 |
| SP 390   | Grail  |     140 |    16.70 |    16.80 |    16.80 |      0 |
| SP 390   | Rare   |     122 |    16.70 |    16.70 |    16.80 |      0 |
| SP 390   | Scarce |     110 |    16.70 |    16.70 |    16.80 |      0 |
| SP 390   | Common |     110 |    16.70 |    16.70 |    16.80 |      0 |

The PC Grail run was around 30 FPS at the median while other suites were running. After the suites finished, repeating the same preview on the same host produced 135 intervals at p50 16.70 ms, p95 16.80 ms and max 50.00 ms, with one interval at or above 50 ms. The SP390 Grail run stayed near the 60 FPS cadence in Chromium touch emulation. Both PC runs are included in the log.

## Draw recovery and focus

| Regression                                              | Before the fix                                   | After the fix                                                                                                                                                                                                                        |
| ------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| V3 expired signature without receipt, wallet approves   | The open pack covered the wallet prompt          | The pack suspends and resumes with the same request ID. The fixture checks bytes and the receipt address and sees exactly one simulated submission                                                                                   |
| V3 expired signature without receipt, wallet cancels    | The open pack covered the wallet prompt          | The pack closes with the existing rejection notice. The same request ID stays saved with the expired signature cleared and no call to submit                                                                                         |
| Rare art request alone stalls for at least 12.1 seconds | Skip, Escape and normal Open never reached Proof | Open, Skip and Escape share a 4-second decode budget measured from receipt confirmation. Art that decodes in time is retained. All three reach the same verified coin, rarity and receipt in Proof even when the image never returns |
| V2 re-connect and Retry with readable paid receipt      | The receipt appeared inline without opening      | Both open and show the paid result for the saved ID, with zero additional signatures and zero submissions                                                                                                                            |
| Unconfirmed fixture                                     | Market offered a continuation it did not render  | Market enables the continuation only for a resumable fixture. The operation returns the original ID and its existing coin and Proof                                                                                                  |
| Pointer held for a partial tear                         | The hint and Open button stayed visible          | Both hide while the pointer is down and return when the held pack springs back                                                                                                                                                       |
| Result heading reached by swipe                         | The focused heading gained a gold outline        | The heading still receives focus. The next Tab target in Proof retains its visible outline                                                                                                                                           |
| Pack failure after click or Enter                       | Focus fell back to BODY                          | The enabled draw button regains focus after the modal closes at PC1440 and SP390. After leaving for Profile, the Profile heading keeps focus                                                                                         |

A slow draw starting with reduced motion now keeps that preference through its current opening, even if the system setting flips off and back on. The previous build emitted a tear vibration during that gap. The regression checks the same Grail receipt through Proof and verifies no vibration or audio.

The review also found that Escape could end the coin transition early and changing wallets left a direct review result open. The new regressions protect the handoff while keeping Escape available afterward, and close the old wallet’s result without moving focus to the new wallet’s draw button. [Review threads](https://github.com/luster-finance/web/pull/57/files)

The regression holds the winning image briefly after Skip and verifies the actual art still appears with the original receipt. A separate case holds the image for at least 12.1 seconds and verifies the panel still reaches Proof. [Image timing review](https://github.com/luster-finance/web/pull/57#discussion_r4919282634)

The V2 paid receipt verifies the buyer, request ID, serial and payment. Checked V2 asset metadata verifies the issued serial and owner and carries no rarity tier. The V2 reveal uses neutral lighting and the verified coin. Recovery tests use local intercepted RPC with actual V2 and V3 receipt encodings. No transaction is sent to Devnet.

The release remains at `32ad89480f3c51f34444d8473190231f739abfb9`. The app uses the existing Market notice Design approved while the LUS-105 notifier PR is open. Market’s draw error branch is the integration point when the notifier reaches this release. [LUS-105](https://github.com/luster-finance/web/pull/51)

## Swipe start after the second design review

Only the seal and upper half of the pack accept a swipe start. The hit area extends 24 CSS px above the pack and 16 CSS px to each side. The second design review superseded the full-pack experiment. The corrected tests first failed against the full-pack version on desktop and mobile Chromium.

At PC1440 and SP390, the same Rare draw stayed intact during a 94% swipe that started at 75% of the pack height. An upper-half swipe returned from 40%, brought back the hint and Open button, and opened the same receipt at 92%. The horizontal difference between the pointer and tear-tip glow was 9.05 px at 40% and 2.29 px at 92% on PC, and 9.33 px and 1.00 px on SP. Each sequence shows a lower-half drag, an upper-half partial drag, the intact pack after release, and an upper-half full drag. [PC sequence](review-pc-gesture.webp) · [SP sequence](review-sp-gesture.webp)

## LUS-98 media

Kept all four existing WebP and MP4 files. The public testnet still serves an immutable, one-year-cached JS chunk that references both legacy filenames for both crop variants. Direct read tests returned HTTP 200 for all four and confirmed their media types. Their removal can be evaluated separately when that release and its rollback path no longer depend on them. [Current public JS chunk](https://testnet.luster.finance/_next/static/chunks/CHtCO8Si.js) · [Original cache discussion](https://github.com/luster-finance/web/pull/52#discussion_r4892921370)

## Browser evidence

Chromium 159 on macOS operated Gacha, Market, coin detail and its Proof tab, Profile and Pulls, Trade Demo, and the review index at PC1440 and SP390. The log records the body headings and navigation targets. It shows no HTTP errors or console warnings/errors. All requests stayed on the fixed or rejected review origin during the before-and-after checks. The only POST was the isolated read-only balance query. [Browser log](review-browser.json)

| Failure focus comparison             | PC 1440                           | SP 390                            |
| ------------------------------------ | --------------------------------- | --------------------------------- |
| Before and fixed, from left to right | [Compare](review-pc-failure.webp) | [Compare](review-sp-failure.webp) |

The browser log also records focus moving from BODY in the rejected preview to the enabled Draw now button in the fixed version. Leaving mid-failure kept focus on Profile on both viewports. Chromium desktop, Chromium phone emulation and Playwright WebKit verified focus after a click and after Enter.

A cold Scarce draw transferred 51,396 bytes of pack art, 94,712 bytes of winning coin art and 13,354–13,389 bytes of lazy opening JS and CSS in Chromium. The release opening video plus its poster transferred 1,887,676 bytes on PC and 1,850,056 bytes on SP. The existing idle-loop video still plays on the Gacha landing view.

## Verification results

- `bun run check` passed 113 tests. `bun run deploy:dry` passed. The production chunks had no review selectors or measurement code.
- The built production Worker passed 90 main-path browser tests, with five conditional skips. V3 approval used one simulated send and cancellation used none. Reconnecting and retrying a saved V2 receipt used no signatures or broadcasts. The production negative test checked URL, header and cookie selectors against the original verified result.
- The exact fixed Worker passed 87 opening and submission tests in desktop Chromium, Chromium phone emulation and Playwright WebKit. Six tests skipped profiles without the required touch or clipboard method. The five isolated route and wallet regressions also passed.
- All six GitHub review conversations were resolved. The exact app source has its own GitHub check run. [App source CI](https://github.com/luster-finance/web/actions/runs/49380564910)
