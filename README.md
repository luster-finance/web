# LUS-80 display currency

Each comparison shows the previous version on the left and the PR head on the right. Chromium opened the English Market in a fresh Japanese-language browser with no currency cookie, visited Profile, opened settings, selected JPY, switched to English and reloaded. The images use the index and rates actually returned by each Worker. The JSON files record the page text, cookies, reference rates, application console and failed HTTP responses.

| Branch | Before | PR build and fixed version | Market | Profile settings |
| --- | --- | --- | --- | --- |
| main | [32c2cdbe](https://32c2cdbe-luster-lus69-preview.yamadaasuma.workers.dev) | [02522f9](https://github.com/luster-finance/web/commit/02522f9567a9940d522b3d1e4861fb60145bcf9f) · [32f01357](https://32f01357-luster-lus69-preview.yamadaasuma.workers.dev) | [1440](main/market-1440.webp) · [390](main/market-390.webp) | [1440](main/profile-1440.webp) · [390](main/profile-390.webp) |
| release/testnet-v3-8857e596 | [testnet](https://testnet.luster.finance) pinned to version 5aaf4d8c-d364-4b3a-b992-d258453d5037 by request header | [66cbd56](https://github.com/luster-finance/web/commit/66cbd56491e0a9276899b1ffcad9c52143dbd331) · [e2a5ce2d](https://e2a5ce2d-luster-lus69-preview.yamadaasuma.workers.dev) | [1440](release/market-1440.webp) · [390](release/market-390.webp) | [1440](release/profile-1440.webp) · [390](release/profile-390.webp) |

## Browser results

Both widths showed the ¥500 ticket as $3.10 and the ¥300 Owl as $1.86. The Worker provided the December 10 ECB rates of 1.0855 USD and 174.98 JPY per euro. The Japanese link showed 500 yen. English, Chinese and Korean links showed 3.10 dollars in their language's currency format. Explicit JPY survived the language switch, reload and return navigation. The guest Profile, Pulls, coin chart, Proof and Activity opened on both builds. No console or uncaught errors were recorded at either width.

The release Market showed a pool EV of $3.23. The main preview had no indexed pool for an EV. To verify populated EV and Recent pulls independently, a separate browser session intercepted only inventory and events and supplied two Owl coins and one settlement. Both components displayed $1.86 and then ¥300 on manual selection. [main fixture](main/fixture.json) · [release fixture](release/fixture.json).

The main order-book verification used browser-local indexer responses and one disposable wallet. Changing display currency from USD to JPY kept a Profile sale at 0.375 SOL and an offer at 0.25 SOL. The coin's Offers tab also showed 0.25 SOL. No transaction was signed. The release branch has guest holdings, pulls and the demo price chart, without the main branch's live order book. [Order observations](main/orders.json)

The original application SHAs were [9ee384b](https://fdaf2970-luster-lus69-preview.yamadaasuma.workers.dev) and [3e18a3f](https://009ec735-luster-lus69-preview.yamadaasuma.workers.dev). The follow-up in each PR changed one test assertion to accept the two yen glyphs used by Chromium and WebKit. The final version tags match the full PR SHAs. Each final preview uses the same previously built application and registered source maps as its original version.

## Test results

| Branch | Local check | Worker dry-run | Full Chromium E2E | Chromium and WebKit first visit and picker |
| --- | --- | --- | --- | --- |
| main | 134 unit tests passed, format, lint and types passed | passed | 74 passed, one optional offline Google tag case skipped | 4 passed |
| release | 94 unit tests passed, format, lint and types passed | passed | 64 passed, one optional offline Google tag case skipped | 4 passed |

The base unit test observed USD for ja-US. The base browser returned JPY for a Korean first visit from Japan. The route suite also tested an unavailable FX publication and the same token payment amount across a currency change. The full suites ran before the final test-only glyph change. The two affected scenarios ran on both browser engines after it.
