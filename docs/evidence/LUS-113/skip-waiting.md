# LUS-113 waiting and late winning art

[Latest fixed version and Linux CI follow-up](ci-recovery.md)

The fixed, non-signing Worker is version `41b6a636-4cc4-4d38-bd57-3f645e04abb4`, tagged with app source `1a3760384db9d6e8aa0d5a3d55bdcc96f2c3a460`. Cloudflare lists only an `ASSETS` binding. The owner’s earlier measurement URL still returns HTTP 200. [Fixed review index](https://41b6a636-luster-lus113-review.yamadaasuma.workers.dev/design-review) · [Design feedback](https://github.com/luster-finance/web/pull/57#issuecomment-7712438220) · [Owner’s measurement](https://cff90db0-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-measure&lang=ja)

| Scenario     | Fixed preview                                                                                                         |
| ------------ | --------------------------------------------------------------------------------------------------------------------- |
| Grail        | [Pontia Dolphin Nymph](https://41b6a636-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-grail&lang=en)      |
| Rare         | [Tiberra Laureate](https://41b6a636-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-rare&lang=en)           |
| Scarce       | [Korvia Owl](https://41b6a636-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-scarce&lang=en)               |
| Common       | [Costa Ornia Twin Pillars](https://41b6a636-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-common&lang=en) |
| Slow receipt | [Press Skip or Escape](https://41b6a636-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-slow&lang=ja)       |
| Failure      | [Localized notice](https://41b6a636-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-failure&lang=ja)        |

## Before and after

The left column is the preceding app source `a4787d68c5201a8c33848def9425d17a3b3879e7`. The right column is the fixed version. The rows show the dialog about 650 ms after Skip or Escape, Proof available before image release, and the same Proof after the image decodes. Chromium on macOS intercepted the Rare prize grid thumbnail and winning art starting before navigation. Each request was held for six seconds. The SP390 run used Chromium mobile touch emulation and the Japanese locale. [Before preview](https://17bcae1f-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-rare&lang=en) · [Browser log](skip-waiting-browser.json)

| Capture                        | Before and after                |
| ------------------------------ | ------------------------------- |
| PC1440, DPR 2, English, Skip   | [Compare](pc-skip-waiting.webp) |
| SP390, DPR 3, Japanese, Escape | [Compare](sp-skip-waiting.webp) |

The white core, ring and localized status appeared on a rendered frame at 368 ms on PC and 364 ms on SP after the action. In the previous version, the dialog stayed black while the art loaded. The new indicator is neutral while either the receipt or its image is pending, and the ring is static with reduced motion.

The four-second image budget still starts at receipt confirmation. Proof was available with the image still outstanding. Focus reached the result heading after the existing fade at 4.62 s on PC and 4.66 s on SP after Skip or Escape. After decoding, the original image entered that card with a 200 ms opacity fade at 6.17 s on PC and 6.05 s on SP. The receipt link was identical before and after insertion. The previous result stayed without art after the image arrived. Both fixed captures recorded zero page errors, zero failing responses and one isolated read-only `getBalance` POST.

## Swipe and transfer

The fixed build still ignores a 94% swipe started on the lower half. An upper-half swipe returns at 40% and opens the same Rare receipt at 92%, with the tip within 2.29 CSS px of the pointer at PC1440 and 1.00 px at SP390 on the completed swipe.

A cold Scarce opening on both sizes transferred 51,396 bytes for pack art, 94,712 for winning coin art and 13,505 for lazy JavaScript and CSS. The previous release opening video and poster transferred 1,887,676 bytes on PC and 1,850,056 on SP. The idle-loop video is separate from the opening path. [Browser log](skip-waiting-browser.json) · [Previous release measurements](review-followup.md)

## Regression coverage

- Skip and Escape are exercised with both Rare URLs intercepted before navigation and held for 700, 3,000 and 6,000 ms. The six cases reproduced the hidden art-wait indicator on the preceding version. At six seconds, Proof is reachable while the browser still waits for the image, then the same receipt and Rare art are checked again after the fade.
- Separate cases cover receipt-only latency, an image held for more than 12 seconds, reduced motion, dismissal and a wallet switch before late art can enter. The fixed-preview browser check also went back to Profile with art outstanding, and opened a second simulated draw with a different ID while releasing the first draw’s image. The old card stayed without art. The production negative case confirms authentic results continue to drive the reveal.
- `bun run check` passed 113 tests. The production dry build and fixture exclusion scan passed. Local production E2E passed 90 tests with five conditional skips. The exact fixed Worker passed 117 opening and submission E2E tests across desktop Chromium, mobile Chromium and Playwright WebKit, with six capability skips. Five isolated navigation and submission route regressions also passed.
- Earlier rarity, swipe range, focus, recovery, transfer and measurement evidence remains available. The owner’s physical iPhone Safari and Android Chrome timings are still pending. [Earlier visual and recovery evidence](review-followup.md) · [Measurement and transfer setup](README.md) · [App source CI](https://github.com/luster-finance/web/actions/runs/49383080970) · [PR checks](https://github.com/luster-finance/web/pull/57/checks)
