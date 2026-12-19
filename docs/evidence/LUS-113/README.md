# LUS-113 pack opening

[日本語の計測プレビュー修正とタッチ確認](measurement-review.md)

[Classic scrollbar and handoff follow-up](handoff-review.md)

[Review follow-up and current fixed preview](review-followup.md)

[Isolated review index](https://cff90db0-luster-lus113-review.yamadaasuma.workers.dev/design-review) · [Browser log](browser.json) · [Decision log](decisions.tsv)

App source `e053de67b521cf50a94cc9d6cf2a0f6e762fa1c3` on release base `32ad89480f3c51f34444d8473190231f739abfb9`. Cloudflare version `cff90db0-e603-47f9-9b2e-6af5f604fd62` carries the app SHA as its tag and has only an assets binding. The PR adds screenshots, recordings, logs and an E2E focus assertion after the tagged app commit. The [first fixed version](https://69b83b28-luster-lus113-review.yamadaasuma.workers.dev/) remains available.

## Review

| Case                | Coin                     | Fixed preview                                                                                      |
| ------------------- | ------------------------ | -------------------------------------------------------------------------------------------------- |
| Grail               | Pontia Dolphin Nymph     | [Open](https://cff90db0-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-grail&lang=en)   |
| Rare                | Tiberra Laureate         | [Open](https://cff90db0-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-rare&lang=en)    |
| Scarce              | Korvia Owl               | [Open](https://cff90db0-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-scarce&lang=en)  |
| Common              | Costa Ornia Twin Pillars | [Open](https://cff90db0-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-common&lang=en)  |
| Slow receipt        | Pontia Dolphin Nymph     | [Open](https://cff90db0-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-slow&lang=en)    |
| Failed receipt      | —                        | [Open](https://cff90db0-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-failure&lang=en) |
| Unconfirmed receipt | —                        | [Open](https://cff90db0-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-unknown&lang=en) |

| Capture                                                           | PC 1440 × 900                             | SP 390 × 844                              |
| ----------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------- |
| Release video, approved reference, implementation (left to right) | [Compare](pc-comparison.webp)             | [Compare](sp-comparison.webp)             |
| Grail, Rare, Scarce, Common (left to right)                       | [Reveals](pc-rarities.webp)               | [Reveals](sp-rarities.webp)               |
| Swiping through Grail and opening Proof                           | [Recording](pc-opening.mp4)               | [Recording](sp-opening.mp4)               |
| Existing result and Proof, separate measurement entry             | [Screenshots](pc-result-measurement.webp) | [Screenshots](sp-result-measurement.webp) |

PC and SP used the release video's local Worker snapshot, the approved prototype SHA `f3c49cbf2356aaf4b4492b5800f3ca0b7196dfe8`, and the fixed isolated Worker. The seal, tear, light and coin motion follow the reference. The app uses the verified coin's art and its existing result and Proof panel. This accounts for the different result layout and the absence of the prototype's demo controls. [Approved reference](https://luster-pr56-f3c49cb.yamadaasuma.workers.dev/)

PC and SP opened Gacha, Market, coin detail and Proof, Profile and Pulls, Trade Demo, and the review index. The browser log records the HTTP status, heading, navigation targets, and matching receipt, rarity and coin for every reveal. Console warnings/errors, HTTP errors and outside origins were empty. The only POST in the captured routes and reveals was the isolated read-only `getBalance`.

## Transfer

Cold-context Chromium Resource Timing `transferSize` in bytes. The old baseline uses the V3 recorded Scarce draw. The art is preloaded on the Gacha page in both versions. Zero-byte entries for the winning art in the new version are cache reuse between the preload, reveal and result panel. The old opening code was bundled with the page and had no dedicated lazy chunk.

| Resource                   | Release PC | Release SP |          Updated PC and SP |
| -------------------------- | ---------: | ---------: | -------------------------: |
| Pack WebP                  |     51,396 |     51,396 |                     51,396 |
| Scarce coin WebP           |     94,712 |     94,712 |                     94,712 |
| Video                      |  1,758,460 |  1,774,562 |                          0 |
| Video poster               |    129,216 |     75,494 |                          0 |
| Lazy opening JS and CSS    |          0 |          0 |              12,860–12,901 |
| Grail / Rare / Common WebP |          — |          — | 109,656 / 89,256 / 116,076 |

## Swipe timing

1. [計測ページ](https://cff90db0-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-measure&lang=ja)を iPhone Safari または Android Chrome で開きます。
2. 封の左端から半分弱まで約1秒かけて右へ引き、離します。封が戻ったら繰り返し、合計3回引きます。
3. 機種名を入力し、コピーした全文かスクリーンショットを共有します。コピーが使えない場合は結果欄を選択できます。

The panel uses the 20th percentile of visible in-swipe animation intervals as its baseline. Reported frequency is browser frame cadence. The dropped-frame estimate sums intervals rounded to multiples of that baseline. The panel separately counts intervals at or above 50 ms and labels runs below 45 samples. Device metadata, samples and the optional model name stay on the page. The capture excludes waiting, result animation and hidden tabs.

| Provenance                                                       | Samples | p50 / p95 / max (ms)  | Baseline            | Estimated dropped / intervals ≥50 ms |
| ---------------------------------------------------------------- | ------: | --------------------- | ------------------- | ------------------------------------ |
| Playwright Chromium 159 on macOS, desktop 1440                   |     236 | 16.70 / 16.80 / 33.30 | 16.60 ms (~60.2 Hz) | 1 / 0                                |
| Playwright Chromium 159 on macOS, iPhone-shaped SP390 with touch |     242 | 16.70 / 16.80 / 33.40 | 16.60 ms (~60.2 Hz) | 1 / 0                                |
| Owner's iPhone Safari                                            | Pending | —                     | —                   | —                                    |
| Owner's Android Chrome, model pending                            | Pending | —                     | —                   | —                                    |

Chromium desktop and phone emulation verified the sampler flow. SP390 and SP360 verified that the full copy button fits before scrolling and the clipboard equals the result. When clipboard permission is denied, tapping Copy selects the entire report. [Mobile copy views](sp-copy.webp) The paired iPhone on the worker host was offline and ADB showed no Android device. Physical results and comparison against the 60 FPS target are pending through the owner.

## Automated verification

- The submission test failed against the release snapshot when no opening appeared after approval. The built production/negative test passed using signed-request recovery and Solana program-account-shaped read-only fixture responses. It checks the verified receipt, Proof, coin, and rarity against attempts to select review cases through URL, header or cookie.
- `bun run check` passed 113 tests. `bun run deploy:dry` passed. Production chunks had no review parameters, machine sampler, routes or measurement UI, and the production Worker responded 404 to the review index and review RPC.
- The built production Worker passed 86 main-path Playwright tests with five existing skips. The negative test also verified the two review URLs return 404 in production.
- Local mobile WebKit page-module and three-browser sort/filter coverage passed 3 and 40 tests respectively, with five capability skips.
- On the fixed Worker, Playwright passed 59 opening tests with four browser-capability skips. The tests exercised keyboard and pointer opening, all four rarities, the same receipt through Proof, slow or broken art, reduced motion, failure, and navigation while waiting. The five existing isolated review regressions covering deposit, wallet approval, replay and Profile also passed.
- This release head uses the existing localized draw error surface. The [LUS-105 PR](https://github.com/luster-finance/web/pull/51) is open. The Market catch that publishes `notice` is the integration point once the shared notifier reaches this release.
