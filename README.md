# LUS-94 / LUS-90 fixed preview verification

[PR #43](https://github.com/luster-finance/web/pull/43) · [Worker version 80](https://cd2ed156-luster-lus69-preview.yamadaasuma.workers.dev/) · [GitHub Actions](https://github.com/luster-finance/web/actions/runs/48810504880)

Worker version `cd2ed156-5747-45c7-b921-4f8e68d8ef8c` carries the complete PR SHA tag `98d34adaf31eeb0231dc26531a85fb4b9da402bc`. The preview serves the existing Devnet demo and an empty physical catalog.

| Chromium at 1440 px | WebKit at 390 px |
| --- | --- |
| [Owl Proof](screens/pc-1440-proof.png) | [Owl Proof](screens/webkit-390-proof.png) · [existing front image](screens/webkit-390-front.png) |

- [Fixed preview navigation and byte checks](fixed-http-and-navigation.json) record same-origin page navigation, JSON and WebP digests, redirects, and the two types of 404. UI requests completed without HTTP errors, console errors or warnings, and browser exceptions.
- [Three rapid WebKit runs](fixed-fast-http.json) completed Market → Profile → Market → Owl → Proof → Activity → Details → Trade Demo and Back/Forward. The completed documents and inventory, events, and asset API requests returned HTTP 200. WebKit cancelled some requests when leaving a document. There were no console errors, uncaught exceptions, or non-read requests. [Restored Profile](screens/mobile-history-profile.png) · [Reopened Proof while its data loads](screens/mobile-history-proof.png)
- The same built Worker WebKit suite had three failures at [main `1a5ba5c`](https://github.com/luster-finance/web/commit/1a5ba5c1e972bcb2fe0da969c218e5c72ed7b089) and four passes at the PR head. [Main log](webkit-red.log) · [PR log](webkit-green.log) · [CI log excerpt](ci-verified.log)
- With a local 750 ms inventory response delay, all three rapid WebKit runs completed with no page errors. A separate local test delayed the actual Profile chunk by 1800 ms and the next document by 180 ms. Both documents returned 200 and the abandoned chunk was cancelled with no import error. [Import timeline](local-webkit-slow-import.json)
