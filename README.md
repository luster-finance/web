# LUS-114 Web PR previews

[Main implementation #59](https://github.com/luster-finance/web/pull/59) ·
[Main-derived proof #60](https://github.com/luster-finance/web/pull/60) ·
[Release port #61](https://github.com/luster-finance/web/pull/61) ·
[Decision log](decisions.tsv)

## Builds and comments

| Base | Current head | Read-only PR build | Fixed version | Single bot comment |
| --- | --- | --- | --- | --- |
| `main` | `381397923d329b74d161e36b36a12124daf8a032` | [Actions](https://github.com/luster-finance/web/actions/runs/49462287596) | [7d699b46](https://7d699b46-luster-web-pr-preview.yamadaasuma.workers.dev) | [#59](https://github.com/luster-finance/web/pull/59#issuecomment-7723330191) |
| Main-derived test base | `e9c0fc721c845aac98eb9ae3b879df46192effdf` | [Actions](https://github.com/luster-finance/web/actions?query=branch%3Atest%2Flus-114-main-head) | [c806196a](https://c806196a-luster-web-pr-preview.yamadaasuma.workers.dev) | [#60](https://github.com/luster-finance/web/pull/60#issuecomment-7723330019) |
| Independent base at active release tip `32ad8948` | `466967699b9a16b8c1b06e019d2133afb42af568` | [Actions](https://github.com/luster-finance/web/actions/runs/49463296491) | [83f6858d](https://83f6858d-luster-web-pr-preview.yamadaasuma.workers.dev) | [#61](https://github.com/luster-finance/web/pull/61#issuecomment-7723401955) |

The [comment snapshots](comments.json) record the GitHub Actions bot writing and editing the same
comment. The trusted verification push workflow used the same checked-in notifier and a real
GitHub Actions pull-request write token. The proof did not modify the default branch.

- Main-derived proof: [first Ready](https://github.com/luster-finance/web/actions/runs/49462334401/attempts/1),
  [new head awaiting upload](https://github.com/luster-finance/web/actions/runs/49462334401/attempts/2),
  [second Ready](https://github.com/luster-finance/web/actions/runs/49462334401/attempts/3).
- Release proof: [first awaiting upload](https://github.com/luster-finance/web/actions/runs/49462334401/attempts/4),
  [first Ready](https://github.com/luster-finance/web/actions/runs/49462334401/attempts/5),
  [new head awaiting upload](https://github.com/luster-finance/web/actions/runs/49462334401/attempts/6),
  [second Ready](https://github.com/luster-finance/web/actions/runs/49462334401/attempts/7),
  [fixture fix awaiting upload](https://github.com/luster-finance/web/actions/runs/49462334401/attempts/8),
  [fixture fix Ready](https://github.com/luster-finance/web/actions/runs/49462334401/attempts/9).

[Cloudflare deployments](deployments.json) record version UUIDs, tagged SHAs and bindings.
[Live marker readback](runtime-markers.json) shows the mutable PR aliases serving current heads
and the earlier fixed URLs still serving their original versions. The first exploratory #59
deployment stored its SHA as a Cloudflare tag, but the runtime metadata binding returned an empty
tag. Subsequent uploads set the SHA explicitly as a plain-text variable.

## Chromium

| Page | PC 1440 | SP 390 |
| --- | --- | --- |
| Main Market | [Screenshot](main-market-1440.webp) | [Screenshot](main-market-390.webp) |
| Main Coin detail | [Screenshot](main-coin-1440.webp) | [Screenshot](main-coin-390.webp) |
| Main Profile | [Screenshot](main-profile-1440.webp) | [Screenshot](main-profile-390.webp) |
| Release Gacha | [Screenshot](release-gacha-1440.webp) | [Screenshot](release-gacha-390.webp) |
| Release Market | [Screenshot](release-market-1440.webp) | [Screenshot](release-market-390.webp) |
| Release coin detail | [Screenshot](release-coin-1440.webp) | [Screenshot](release-coin-390.webp) |
| Release Profile | [Screenshot](release-profile-1440.webp) | [Screenshot](release-profile-390.webp) |
| Release Trade Demo | [Screenshot](release-trade-1440.webp) | [Screenshot](release-trade-390.webp) |
| Release coin 58 before and after | [Before](release-coin-58-before-1440.webp) · [After](release-coin-58-1440.webp) | [Before](release-coin-58-before-390.webp) · [After](release-coin-58-390.webp) |
| Release coin 59 after | [Screenshot](release-coin-59-1440.webp) | [Screenshot](release-coin-59-390.webp) |

[Main body, URLs and console](main-browser.json) · [Release body, URLs and console](release-browser.json) ·
[Main navigation](main-navigation.json) · [Release navigation](release-navigation.json).
Both viewports used fresh anonymous Chromium contexts. The final release assets 58 and 59
returned HTTP 200 and the quote POST returned HTTP 405. [API readback](release-final-api.txt).
The [before capture](release-before-browser.json) records the expected 503 and console error for
coin 58. The release unit tests preserve the separate design-review fault scenarios.

## Rollout and account boundary

Cloudflare's GitHub App covers the organization. [LP's comment](https://github.com/luster-finance/lp/pull/24#issuecomment-7688677213)
and [Docs' comment](https://github.com/luster-finance/docs/pull/16#issuecomment-7616046513) were live.
Workers Builds returned `12040` for the Web testnet Worker. Web repository Actions secret and
variable lists were empty. The existing local Wrangler OAuth login could upload to a separate
Worker using the project's Wrangler 4.172.1. The isolated uploads contained assets, version metadata
and, after the first probe, the public head SHA. No storage or secrets were bound.

The native [Workers Builds integration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/#api-token)
uses a deploy credential for build commands. The current setup keeps that credential out of PR code.
A production automatic cloud uploader would need a trusted publisher with credentials isolated from
PR code. Until that exists, a maintainer publishes the reviewed head and refreshes the comment.

[GitHub requires the notification workflow on the default branch](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run).
After the default-branch workflow is installed, apply the read-only preview build port to the active
release, open or update a PR to each base, and check the real notification trigger. The proof leaves
both active bases and the existing testnet Worker at their starting revisions.

[Cloudflare's documented quotas](https://developers.cloudflare.com/workers/previews/#limits) are 100
Previews per Worker on Free and 500 on paid plans, with 100 deployments per Preview. Fixed URLs
identify a deployment within retention. The experiment confirmed that the existing account could
serve deployments over its current workers.dev subdomain.
