# Gacha draw entry

On `/` the machine panel has one `Draw now` button (and a fixed copy of it in `#draw-bar` on a phone once the panel scrolls away). Signed out, the first press opens Privy sign-in. Signed in with a funded wallet, it requests a draw and the reveal follows.

## Sub-features

- `draw-signed-out` opens Privy from the panel and from the phone's fixed bar.
- `draw-first-press` keeps the first press working when a stock response lands between pointer-down and pointer-up (LUS-82).
- `draw-panel` shows one action, the struck price and no guide or draw-rule entry.
- `draw-real` sends one Devnet draw. Owner request only.

## How to get to it (user POV)

- Open `/` and choose `Draw now` in the machine panel.
- On a phone, scroll past the panel and choose `Draw now` in the bar fixed to the bottom.
- From a coin, choose `Draw now` in its sheet or on `/coins/NN`; it returns to `/` and opens Privy.

## Driving it with verify.ts

Preconditions:

- Baseline preview is healthy and signed out.
- Network reaches `auth.privy.io`.

- **Signed-out entry.** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts drive routes.spec.ts -g "signed out, Draw now opens Privy on the panel and on the phone's fixed bar" --label draw-signed-out`. Both engines pass; `#privy-modal-content` becomes visible after one click, from the panel and (WebKit) from `#draw-bar`.
- **First press during a stock response.** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts drive routes.spec.ts -g "signed out, an inventory response during a press keeps Draw now opening Privy" --label draw-first-press`. The test holds the first `/api/v3/inventory` answer, presses the button, releases the answer so `#m-left` reads `3/100`, then lifts the pointer. Privy opens in both engines.
- **Panel content.** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts drive routes.spec.ts -g "the gacha panel has no guide and no draw-rule entry, only Draw now" --label draw-panel`.
- **Look.** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts look '/?lang=en' --width 1440` and `bun .agents/skills/verify-luster-web/scripts/verify.ts look '/?lang=en' --width 390`. The JSON shows `sameOrigin: true`, h1 `Luster Coin Pack`, and empty `pageErrors`.
- **Real draw (owner request only).** `V3_KEYPAIR=<test-only key> BASE_URL=<url> bunx playwright test v3-draw.devnet --project=desktop-chromium`. It spends one coin of shared stock and writes to `shots/v3-draw/`.

## Gotchas

- Signed out the button never rerenders on stock reads (`started` stays false until a wallet exists), so a failure of `draw-first-press` means a new render path was added, not flakiness.
- The design-review build (`bunx vite build --mode design-review`, opened at `/design-review` or on a pinned preview with `DESIGN_REVIEW_URL`) covers the funded, deposit and approval states without a wallet. The normal build does not serve those states.
- Privy shows a console warning banner in the page; it is not an app error.
