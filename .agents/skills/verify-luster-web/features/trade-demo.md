# Trade demo

The trade demo lets a visitor list and trade coin #79 as two fictional collectors. The price chart and history reflect the simulated sale.

## Sub-features

- The collector lists the coin at a demo price.
- The visitor switches to the buyer and completes a simulated trade.
- **Reset demo** restores the initial owner and history.

## How to get to it (user POV)

Open **Try a demo trade** in Market or go to `/trade-demo?lang=en`.

## Driving it with verify.ts

```sh
verify drive trade-demo.spec.ts -g 'at 1440px' --project desktop-chromium --label trade-1440
verify drive trade-demo.spec.ts -g 'at 390px' --project mobile-webkit --label trade-390
```

The test opens the demo in four languages, lists at 0.375 demo SOL, and switches from Mira to Noor. It checks the simulated confirmation, the owner, the chart and the new history row. Reload keeps the trade in the original tab. A new tab starts fresh.

## Gotchas

- This test starts a separate fixture Worker from the default build through `e2e/display-worker.ts`. It closes that Worker when the test ends. Use the trace for the demo URL, since that URL differs from the one in `look`.
- The test checks that the demo only requests its own origin and makes no API requests.
