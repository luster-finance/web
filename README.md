# LUS-111 final review verification

[Fixed preview](https://240a033d-luster-lus69-preview.yamadaasuma.workers.dev/) · [Application head](https://github.com/luster-finance/web/commit/8d9e1280da027e0daca61f7e35d2f11e22300501) · [Base window and post-release measurement plan](https://github.com/luster-finance/web/blob/8d9e1280da027e0daca61f7e35d2f11e22300501/docs/evidence/LUS-111/README.md#release-measurement)

The full application SHA `8d9e1280da027e0daca61f7e35d2f11e22300501` matches the version tag read back from the isolated Worker. Version `240a033d-6512-4a7a-bee2-68104390dcdb` includes release #48. Dedicated preview D1 and version upload only. The active preview deployment and weights were identical before and after upload.

| Stub response on A, then 403 on B if called | Before | Final head |
| --- | --- | --- |
| HTTP 200 with bare null | A/B/A/A, 2s and 4s, reported 429 + 403 | A/B, no delay, reported invalid response + 403 |
| Missing result and error | Returned undefined from A | A/B, no delay, reported invalid response + 403 |
| HTTP 429 or valid JSON-RPC error code 429 | A/B/A/A, 2s and 4s | A/B/A/A, 2s and 4s |
| Valid null result | A, success | A, success |

The six malformed-envelope tests failed on the previous PR head. All 36 indexer tests pass on this revision. The final built Worker also received HTTP 200 with bare null, then HTTP 403 on a local scheduled invocation. It contacted A and B once each, rejected the invocation and recorded the malformed response and 403 without recording a 429. [Scheduled readback](workerd-null.json). Full package check passed with 113 unit tests. Both package and preview dry runs passed. [Sanitized comparison](rpc-cases.json) · [Local workerd results](workerd.json)

| Local Playwright command (loopback Worker and local stub RPC) | Outcome |
| --- | --- |
| `bun run test:e2e` | 5 skipped, 85 passed |
| `bunx playwright test page-module.spec.ts --project=mobile-webkit` | 3 passed |
| `bunx playwright test sort-filter.spec.ts` | 5 skipped, 40 passed |

The desktop suite skips the optional real analytics-tag fixture and four Activity fixtures restricted to design-review mode on this normal build.

All ten preview checks required the exact URL and HTTP 200, expected H1 and page-specific body text. The browser made 324 reads on the isolated version. There were no writes, external hosts, warnings, console errors, page exceptions or HTTP errors. The test used anonymous Chromium at 1440×900 and 390×844. Public traffic and the post-release KPI are owned by the Tech Lead. [Per-page counts](browser.json) · [Check summary](checks.json)

| Screen | Desktop | Mobile |
| --- | --- | --- |
| gacha | [1440 px](gacha-1440.webp) | [390 px](gacha-390.webp) |
| market | [1440 px](market-1440.webp) | [390 px](market-390.webp) |
| coin | [1440 px](coin-1440.webp) | [390 px](coin-390.webp) |
| profile | [1440 px](profile-1440.webp) | [390 px](profile-390.webp) |
| trade | [1440 px](trade-1440.webp) | [390 px](trade-390.webp) |
