# Market prize pool

`/market` lists all 100 coins with their pool status and draw odds from the index, with tier, filter and sort controls. `/` shows the same pool as tiers, drop rates, coins left and the expected value.

## Sub-features

- `pool-odds` marks coins still in the pool with `Draw odds: 1/N` and drawn coins with `Drawn`.
- `pool-filter` narrows to `In gacha` and by metal; `pool-sort` orders by serial.
- `pool-refresh` rereads every 10 s while the index reports a run in progress.
- `pool-unavailable` shows `Pool unavailable` with a retry when the API fails.

## How to get to it (user POV)

- Choose `Market` in the header, or open `/market`.
- From `/`, read the coins left and drop rates in the machine and the prize pool below it.

## Driving it with verify.ts

Preconditions:

- Baseline preview is healthy. The test routes `/api/v3/inventory` and `/api/v3/refresh` itself.

- **Odds, filters, sort, refresh, failure.** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts drive routes.spec.ts -g "Market shows the actual pool odds on available coins" --label market-pool`. Coin 7 reads `Draw odds: 1/3`, then `Drawn` after the fixture removes it and the clock advances 10 s; a 503 shows `Pool unavailable`.
- **Recent pulls failure.** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts drive routes.spec.ts -g "Recent pulls reports its own failure while the prize pool is still loading" --label market-recent`.
- **Look.** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts look '/market?lang=en' --width 1440` and `--width 390`.

## Gotchas

- Without the fixture, stock reads `—` until the local index run finishes, and `Pool unavailable` if public Devnet RPC refuses it. Neither is a page failure; use the fixture for assertions.
- A real index needs `V3_RPC_URLS` and a run; production reads never start one.
