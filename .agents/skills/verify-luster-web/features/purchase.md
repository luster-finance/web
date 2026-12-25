# Purchase states

After sign-in, **Draw now** checks the pool and the price. A low balance opens **Add SOL**. With enough SOL, the next screen is wallet approval. A busy, paused or sold-out pool can stop the journey earlier.

## Sub-features

- Ready and blocked buttons reflect the pool state.
- Insufficient balance shows the cost and **Add SOL**.
- The funded path shows an approval prompt. Stop at this screen.
- If the wallet never answers the approval, the purchase stops and shows **You weren’t charged for the draw**.
- After approval, the button shows **Drawing your coin…** until the result arrives.
- Review links show sample notices, saved pulls and results without performing a purchase.

## How to get to it (user POV)

For local verification, start the purchase fixture with `verify up --mode pr-preview` after stopping any other local run. Open `/purchase-review`. Follow the English links for ready, busy, paused, sold out and the balance cases. Press **Draw now** to see **Add SOL** or **Simulated wallet approval**. Leave the approval unanswered.

## Driving it with verify.ts

```sh
verify drive purchase.preview.spec.ts -g 'a wallet with empty SOL is asked to add some' --label purchase-add-sol
verify drive purchase.preview.spec.ts -g 'no press opens the wallet while the buyer cannot draw' --label purchase-blocked
verify drive purchase.preview.spec.ts -g 'the same timeout toast loses its retry' --label purchase-timeout
verify look '/purchase-review' --width 1440
verify look '/purchase-review' --width 390
verify look '/?purchase=ready&balance=empty&press=1&lang=en' --width 1440 --dialog 'Add SOL'
verify look '/?purchase=ready&balance=empty&press=1&lang=en' --width 390 --dialog 'Add SOL'
verify look '/?purchase=ready&balance=enough&press=1&lang=en' --width 1440 --dialog 'Simulated wallet approval'
verify look '/?purchase=ready&balance=enough&press=1&lang=en' --width 390 --dialog 'Simulated wallet approval'
verify look '/?purchase=drawing&lang=en' --width 1440
verify look '/?purchase=drawing&lang=en' --width 390
verify look '/?purchase=signature-timeout&lang=en' --width 1440
verify look '/?purchase=signature-timeout&lang=en' --width 390
```

The empty-balance test reaches **Add SOL**, checks the price and confirms no approval prompt opens. Escape returns focus to **Draw now**. The blocked-state test confirms these presses request no approval. The timeout test checks that the notice offers another draw only while the pool is open.

In the screenshots, check these at both widths:

- `balance=empty`: the **Add SOL** sheet.
- `balance=enough`: the **Simulated wallet approval** prompt.
- `purchase=drawing`: the button reads **Drawing your coin…**.
- `purchase=signature-timeout`: the notice **You weren’t charged for the draw**, with **Draw now** ready again.

## Gotchas

- `press=1` opens the next screen with fixture data. Do not select an approval action or use those URLs on a normal build.
- `drive` sets `PR_PREVIEW_URL` only for a local `pr-preview` run. On a normal run these tests are skipped, so `drive` fails.
- Use the [preview isolation notes](../../../../docs/PR-PREVIEW.md#isolation-and-rollout) for what the fixture Worker serves.
