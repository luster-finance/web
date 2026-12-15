# LUS-113 Linux CI follow-up

The previous PR head `aa4e651a32e5711ce56a60ba63ffbe30fdfa2f97` passed 111 isolated tests and failed six. The fixes are in app source `8d02ef5a08d67fc3288efabe782394377f446459`. Its fixed review Worker is `02e595f1-b65a-4f16-9420-bca551de015f`, with the exact app source as its version tag and one assets binding. [Previous CI job](https://github.com/luster-finance/web/actions/runs/49384229418/job/151991015805) · [Fixed review index](https://02e595f1-luster-lus113-review.yamadaasuma.workers.dev/design-review) · [Browser traces](ci-browser.json)

The local Linux run used Ubuntu 26.04.1 x86-64 under Docker Desktop on macOS ARM64, Node 24.22.3, Bun 1.4.4, Playwright 1.65.2, Google Chrome 159.0.8154.58 and WebKit 27.2 build 2388. The review server used the same Vite mode, Wrangler configuration and preview entry point as CI. The original CI run ran on GitHub's Ubuntu 26.04 runner. The translated local runtime is suitable for the behavior probes. Its absolute timings are observations of that run.

## Fullscreen and input

| Classic scrollbar, Linux Chrome                     | Before         | After                              |
| --------------------------------------------------- | -------------- | ---------------------------------- |
| Viewport and visual viewport                        | 1440 × 900     | 1440 × 900                         |
| Dialog bounds at CSS coordinates (0, 0)             | 1425 × 900     | 1440 × 900                         |
| Dialog hit at the lower-right viewport pixel        | No             | Yes                                |
| Root overflow and gutter                            | Hidden, stable | Hidden, auto during the pack modal |
| Window scroll before and after a 500 px wheel input | (0, 0)         | (0, 0)                             |

Both measurements had full stylesheet rules applied, a complete document, and an open top-layer modal. Tab and Shift+Tab stayed among the pack controls. The classic scrollbar gutter left 15 px outside the dialog even with the root locked. Setting its width to `100vw` in the probe filled the bounds but left the last pixel outside hit testing. The CSS releases the gutter only while the pack is modal. [Linux Chrome before and after](ci-viewport-comparison.webp)

## Wait and failure timing

The original Linux WebKit Skip 700 ms test reached the input more than four seconds after the winning image had decoded. Going directly to the result was correct. In the original Escape 700 ms test the image remained pending, and WebKit showed the status 1,137 ms after input, after the test's 550 ms wall-clock assertion had expired. The original 3,000 ms and 6,000 ms cases passed in an ordinary local run. Both reproduced the CI assertion failure when the local probe delayed delivery of the 350 ms callback. The status later appeared while the winning image remained pending.

A separate clock-controlled probe exposed an app bug. At 350 ms, the status and ring CSS were active while the preceding opacity animation had left the orb container at opacity 0. Expected opacity was 1. Canceling the outgoing orb animation as the waiting light takes over prevented that conflicting write. The side-by-side SP390 capture uses a separate probe that makes only the outgoing orb animation finish late, with the pack already faded out. [Linux WebKit before and after](ci-waiting-comparison.webp)

The amended tests pause the browser clock and hold both Rare image requests before navigation. They cover a decoded image released 200 ms after input, the absence of a status at 349 ms, and the white core, ring and status at 350 ms while art is pending. At 3,999 ms after receipt confirmation the test is still waiting. At 4,000 ms it can proceed to Proof with the original receipt, then attach the released image to the same card. These times advance the app clock. Image responses, focus and motion are observed through the browser.

The original after-tear failure probe did not reach a wait when the fixture delivered its failure at the opening phase. A controlled Linux run observed the sequence from tear to open to error without a waiting status. The amended test holds the fixture outcome until the status is visible, releases the failure, and checks that the overlay closes, the existing notice appears and Draw now regains focus.

## Verification

- The isolated Linux Chrome regression passed. All seven affected and paired Linux WebKit cases passed, including the 700, 3,000 and 6,000 ms Skip/Escape pairs and failure after visible waiting. The first fixed matrix found that Playwright does not support mouse wheel input on mobile WebKit. The scroll-lock case now uses a wheel on desktop and PageDown on mobile, while retaining geometry, focus and scroll assertions on both. The mobile WebKit rerun passed on Linux. The follow-up changed only the test, so the fixed Worker still runs the PR’s app source.
- `bun run check` passed 113 tests. The public configuration passed `bun run deploy:dry` and the review marker exclusion scan. Production E2E passed 90 main cases, three page-module cases and 40 sort/filter cases, with the expected conditional skips. The production fixture-exclusion test used the original verified receipt.
- Five isolated route cases passed on the fixed Worker. Browser checks at PC1440 and SP390 operated Gacha, Market, coin detail and Proof, Profile and Pulls, Trade Demo and the design index. Page headings and origins matched, with zero console errors and no failing HTTP responses. The comparison log includes the earlier review origin for the separate before capture.
- The owner's earlier measurement URL still returns HTTP 200. [Owner's measurement](https://cff90db0-luster-lus113-review.yamadaasuma.workers.dev/?review=pack-measure&lang=ja) · [Earlier timing, rarity and gesture evidence](skip-waiting.md) · [PR checks](https://github.com/luster-finance/web/pull/57/checks)
