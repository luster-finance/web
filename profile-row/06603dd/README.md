# PR #44 browser evidence

- Release baseline `31967d44dff5c939307ca229fdc42065a53c7b31` includes #57.
- PR head `06603dd6717a99b6cfc3ffb57b09a883e5a7577d`.
- [Isolated Worker version 9bf42d53](https://9bf42d53-luster-lus69-preview.yamadaasuma.workers.dev/profile?lang=en). The version tag matches the full PR head. It has its own D1 with no shared R2, production routes, schedules or secrets.
- Public testnet target is December 16 JST. The observations here cover the isolated preview and the read-only public testnet comparison.

## Profile Pulls

Both captures use a generated test wallet and the seeded pull fixture. On the release baseline, pressing the blank part of the row leaves the list open. On the preview, the same press opens the result, then the test expands Proof. The different currency display comes from the local and Cloudflare environments.

| Browser | Release after pressing the row | Fixed preview after pressing the row and expanding Proof |
| --- | --- | --- |
| Chromium, 1440 CSS px | ![Release row on desktop](before-1440.png) | ![Result and receipt on desktop](after-1440.png) |
| WebKit, 390 CSS px | ![Release row on mobile](before-390.png) | ![Result and receipt on mobile](after-390.png) |

The original regression fails on release in both engines at the first `Draw result` visibility assertion. On the fixed production-mode build, clicking or tapping the blank area and tier label, plus pressing Enter and Space on the coin name, opens the same Proof receipt. The full row measures at least 44 CSS px and both edges hit the same button. The Tx action opens its original Solana Explorer URL in a new tab while the result stays closed. The Explorer response is a fixture.

## Checks

- `bun run check` passed with 113 unit tests. `bun run deploy:dry` passed.
- The local built Worker reported `clean-head` for `06603dd`. Five selected route regressions passed in both browsers locally and on the fixed preview.
- The preview served Gacha, Market, Coin, Profile, and Trade Demo. Both browsers opened Gacha odds and the Privy entry, Market Sort & filter, Coin Proof, signed-out Pulls, and completed a demo listing and purchase. All 10 document responses were HTTP 200, remained on the preview origin, and had zero uncaught page errors or same-origin HTTP errors. See the [route logs](preview-routes.json).
- WebKit logged style CSP errors with the Privy iframe and its blank frame. The [public testnet comparison](testnet-routes.json) reproduced the same messages. Signed-out UI operations succeeded on both origins.
- [GitHub Actions](https://github.com/luster-finance/web/actions/runs/49478342993) and [PR review](https://github.com/luster-finance/web/pull/44).
- Real Privy login and actual wallet signing, drawing, payment, and transaction settlement remain unverified.

