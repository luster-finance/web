# Pack handoff with classic scrollbars

The pack keeps the Gacha page in place and the flying coin finishes in the result image’s box. The public build check now fails when it finds review code or cannot inspect its inputs.

[Fixed isolated review](https://76755962-luster-lus113-review.yamadaasuma.workers.dev/design-review) · [Pullfrog finding](https://github.com/luster-finance/web/pull/57#discussion_r4920357801) · [PR checks](https://github.com/luster-finance/web/pull/57/checks)

The fixed URL runs Cloudflare version `76755962-ad73-4558-b435-4c8175039ebb`, tagged with app commit `2bbd10c9018b000baed03634bf731e972f1e44b7`. Its only binding is `ASSETS`. The review wallet is simulated. [Original owner measurement URL](https://cff90db0-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-measure&lang=ja) · [Original device instructions and results](README.md#swipe-timing)

## Before and after in Linux Chrome

Both versions ran the built isolated Worker in Ubuntu 26.04.1 x86-64 under Docker Desktop on ARM64. Chrome 159.0.8154.58 used a classic 15 px scrollbar on PC1440. SP390 used a touch-enabled iPhone-shaped Chromium viewport with no reserved gutter. The browser approved the simulated funded draw, opened the pack, verified the same receipt in Proof, closed with Escape and checked focus on the draw button.

| Measurement in CSS px                  | PC1440 before `69925d57`          | PC1440 after `2bbd10c`            | SP390 before and after        |
| -------------------------------------- | --------------------------------- | --------------------------------- | ----------------------------- |
| Header x, before / pack / result / end | 112.50 / 120.00 / 112.50 / 112.50 | 112.50 / 112.50 / 112.50 / 112.50 | 16.00 / 16.00 / 16.00 / 16.00 |
| Flight end (x, y, width, height)       | 637.94, 226.05, 164.08, 164.08    | 630.45, 226.06, 164.08, 164.08    | 118.27, 78.30, 153.47, 153.47 |
| Real art (x, y, width, height)         | 630.45, 226.06, 164.08, 164.08    | 630.45, 226.06, 164.08, 164.08    | 118.27, 78.30, 153.47, 153.47 |
| Flight minus result, left / right      | +7.48 / +7.48                     | 0 / 0                             | 0 / 0                         |
| Flight minus result, top / bottom      | −0.016 / −0.016                   | 0 / 0                             | 0 / 0                         |
| Pack hit points, left / right / bottom | Hit / Hit / Hit                   | Hit / Hit / Hit                   | Hit / Hit / Hit               |

The old modal released the gutter to make the full viewport hit-testable. That widened the document from 1,425 px to 1,440 px during the pack. The fix keeps that modal width and reserves the measured 15 px on the background body while the pack is open. The result sheet opens while scroll is still locked, and the transition reads the destination rectangle after closing the pack. The Chrome regression failed on the old header position and both image edges, then passed with the fix.

| Evidence   | PC 1440 × 900                                                      | SP 390 × 844                                                       |
| ---------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Comparison | [Before and after with measured edges](handoff-pc-comparison.webp) | [Before and after with measured edges](handoff-sp-comparison.webp) |
| Recordings | [Before](handoff-pc-before.mp4) · [After](handoff-pc-fixed.mp4)    | [Before](handoff-sp-before.mp4) · [After](handoff-sp-fixed.mp4)    |

The comparison uses screenshots of the open pack and settled result. The overlaid lines show the measured final flying image and result image edges. [Raw viewport, geometry and receipt log](handoff-layout.json)

## Fixed review Worker

On PC1440 and SP390 the browser read Gacha, Market, the coin detail and Proof tab, Profile and Pulls, Trade Demo and the review index on the fixed `workers.dev` origin. The four rarity cases showed the expected coin, decoded art and matching receipt in Proof. The sampler accepted three swipes on both sizes and copied the rendered report. Each run logged zero console errors, zero HTTP errors and only the isolated `getBalance` POST. The original owner measurement URL still returned 200 and displayed its panel. [Browser route, result and sampler log](handoff-preview.json)

## Public build guard

The previous Actions job logged `rg: command not found` inside the shell condition and still passed. The workflow now runs the Bun scanner immediately after the public dry run and before building the isolated review. It passed on 99 server and 377 client JavaScript/CSS files in the public build. The isolated build and a fixture with a marker failed, a client tree without any JavaScript/CSS failed, and an unreadable server chunk failed with `EACCES`. The marker-free fixture passed. [Previous Actions job](https://github.com/luster-finance/web/actions/runs/49392878734/job/152021535814)
