# Trade demo

`/trade-demo` lets a visitor list and buy coin #79 as two fictional collectors. Listing and sale history stay in the browser tab; no wallet is used and Profile does not change.

## Sub-features

- `demo-list` lists #79 at a price as the first collector.
- `demo-buy` switches collector and buys it; the history and chart update.
- `demo-reset` returns to the initial state.

## How to get to it (user POV)

- From the Market prize pool, open the trade demo link, or open `/trade-demo`.

## Driving it with verify.ts

Preconditions:

- `dist/` is built (`up` builds it). The test starts its own Wrangler test harness from `dist/server` with fixed rates unless `DEMO_PREVIEW_URL` points at a pinned preview.

- **List, switch, buy in every language.** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts drive trade-demo.spec.ts -g "at 1440px" --project desktop-chromium --label trade-demo-1440` and `-g "at 390px" --label trade-demo-390`. Each locale lists, switches collectors, buys `Rialva Mandorla Ducat #79`, and records no page or console errors.
- **Look.** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts look '/trade-demo?lang=en' --width 390`.

## Gotchas

- `BASE_URL` does not apply to this spec; it uses `displayURL` from `e2e/display-worker.ts`.
- Set `DEMO_SHOTS=<dir>` to keep the test's own full-page screenshots.
