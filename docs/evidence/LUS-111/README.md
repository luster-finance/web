# LUS-111 • Worker errors

Initial verification (before the RPC response review). The PR body links the final head, fixed preview and screenshots. Code under test: `69f4829b4f8da87021993e572cbf26350dad3418` on release base `f304055`. The fixed version is `f0c36ed8-a727-4f8a-bc3a-bf264eeb4ddb` on the existing preview Worker and dedicated D1. [Open fixed preview](https://f0c36ed8-luster-lus69-preview.yamadaasuma.workers.dev/) · [Linear](https://linear.app/luster-finance/issue/LUS-111)

## Public baseline

Cloudflare's count of error-level events divided by events at all levels was **13,236 / 169,663 (7.80%)**. Multiple spans and log entries may describe one invocation. This metric cannot count affected shoppers or failed HTTP requests. The requested interval was Dec 7 14:01 through Dec 14 00:00 JST. Retention clipped the level query's start to 14:07:43 and the other historical queries' starts differed by a few minutes.

| Error event               |         Count | Worker path and user impact                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------- | ------------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Upstream 429 / 403        | 4,669 / 1,490 | Cross-grouping span name and error matched all 6,159 to `fetch`. The indexer used to retry a rate-limited provider three times before trying a fallback. A refused provider gives 403. If every state read fails, ownership and availability remain at the last indexed slot. If only history fails, state can advance and history remains queued. Individual fetch spans alone do not identify an affected user or method. |
| Existing D1 columns       | 2,580 / 2,566 | All 5,146 were `d1_run` spans for `metadata_retry_at` / `misses`. Page reads, cron and explicit refresh called the same schema initializer. Catching every ALTER exception let a current DB proceed but also hid genuine migration failures.                                                                                                                                                                                |
| Scheduled index failures  |         1,367 | Six stack groups had the same scheduled failure message. An exhausted state read leaves the last snapshot visible. The release base already reports scheduled rejection to Workers. Prior repair [#40](https://github.com/luster-finance/web/pull/40) documented a stale index lasting over five hours.                                                                                                                     |
| Unsupported redirect mode |           303 | Error-field count includes related events. 101 outbound POST spans contained this error. Message groups contained 98 fetch-origin and 3 scheduled-origin messages. Old workerd rejected the authenticated provider's fetch before transmission. The base already enables the compatibility flag and rejects redirect forwarding.                                                                                            |
| Refresh and timeout       |       87 / 25 | 87 POST spans referenced the refresh route. Exhaustion returns HTTP 502 with the prior index status. The 25 outbound GET timeout spans involved display rates, which can use a recent saved publication. Counts do not establish one client-visible failure per span.                                                                                                                                                       |

Error-level types were span 11,521, cf-worker 1,496, span_event 129 and cf-worker-event 90. Among entries with an origin, 1,376 were scheduled and 210 fetch. Origin was absent from the remaining events. These dimensions overlap.

In the **complete final 24 hours** of the baseline (Dec 13 JST), there were **1,274 / 39,324 errors (3.24%)**. The two duplicate-column groups accounted for 634 each. There were six other error events and zero 429, 403 or redirect errors. If only those 1,268 events disappeared, the arithmetic would be 6 / 38,056 (0.016%). Incoming traffic, success spans and upstream health can all change after release.

## Reproduction

| Check                                                                                         | Before                                                        | Fixed code                                                                                                                                                       |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Concurrent runs against current, either partial, and old schemas, with independent D1 handles | Eight ALTER attempts per case including reads                 | 0 / 1 / 1 / 2 attempts respectively. Exactly one writer indexed 100 assets.                                                                                      |
| Permanent ALTER failure                                                                       | Original cause swallowed                                      | Failure stored before RPC work, visible to readers, next run succeeds after repair.                                                                              |
| HTTP or JSON-RPC 429 with healthy fallback                                                    | Three limited calls and 6s of scheduled waits before fallback | One limited call, immediate fallback; the next read uses the working provider.                                                                                   |
| HTTP 429 with a 403 alternative                                                               | Alternative reached only after exhausting first provider      | Tries the alternative once, then backs off 2s and 4s on the limited provider. Next invocation starts with the configured primary again. No endpoint is disabled. |

`bun test tests/index-v3.test.ts` reproduced eight failures on the base implementation. On the fixed code all 28 passed, including recovery of queued history and owner updates. `bun run check` passed 105 tests. `bun run deploy:dry` and the isolated version-upload dry run passed.

The normal built Worker ran in local workerd with a new local D1 missing both columns and three loopback HTTP stubs. A scheduled handler held the index lease while a forced refresh returned HTTP 200 and skipped. The run recovered past 429 and 403, wrote 100 fixture rows at slot 111, then a second refresh advanced the slot to 112. Across both successful runs the limited, refused and healthy stubs saw 2, 2 and 8 calls. When the last stub also failed, the scheduled outcome was `exception`, slot and timestamp remained unchanged, and all three causes were visible. Counts in that failed run were 3, 1 and 1. These slots are synthetic.

The two repository workerd E2Es passed on the same build. Run `bun run deploy:dry`, then `BASE_URL=http://127.0.0.1:53641 bunx playwright test preferences.spec.ts --project=desktop-chromium -g 'failed scheduled read|reaches the authenticated RPC'`. Those tests create their own local Worker fixtures with an offline upstream.

## Browser evidence

Fresh anonymous Chromium contexts loaded the five routes at 1440×900 and 390×844. The check required HTTP 200, the expected H1 and route-specific body text. The ten captures made 324 read requests to the isolated preview, with zero other domains, write requests, console warnings/errors, page exceptions or HTTP errors. A preliminary desktop pass also loaded Gacha, Market and coin detail while choosing a visible chart-page text assertion. Neither pass opened the public service. The existing preview deployment ID and traffic weights matched before and after the version upload. [Per-page counts](browser.json)

| Page       | Desktop                   | Mobile                  |
| ---------- | ------------------------- | ----------------------- |
| Gacha      | [1440](gacha-1440.webp)   | [390](gacha-390.webp)   |
| Market     | [1440](market-1440.webp)  | [390](market-390.webp)  |
| Coin #10   | [1440](coin-1440.webp)    | [390](coin-390.webp)    |
| Profile    | [1440](profile-1440.webp) | [390](profile-390.webp) |
| Trade demo | [1440](trade-1440.webp)   | [390](trade-390.webp)   |

## Release measurement

The Tech Lead records the instant the fix receives full traffic, then queries the public service for the contiguous 24 hours immediately before and after that instant. Use epoch milliseconds and the same count aggregation and service × level grouping for both windows. Verify the returned timeframe and retention coverage. Report all level counts, the denominator and error percentage per window. Confirm that duplicate-ALTER spans stop, compare upstream and scheduled failures, and check indexed slot, age and history backlog on read-only inventory snapshots. A lower event rate with a stalled index would fail the operational check.

```sh
cf o11y telemetry query --body "$(jq -c --argjson from "$FROM_MS" --argjson to "$TO_MS" '.timeframe = {$from,$to}' docs/evidence/LUS-111/service-level.json)" |
  jq '.calculations[0].aggregates | map({level: .groups[-1].value, count: .value})'
```

Take the public 1440/390 screenshots outside the comparison windows when possible. Otherwise record their times and read requests and retain them in the overall KPI. Only the measured post-release window determines whether error events fell below 1%.
