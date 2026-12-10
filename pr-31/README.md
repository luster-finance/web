# LUS-75 fixed preview for PR #31

Commit `adb9fb98b8f7bc542248166a7b147ff2b71f421b` · [Application](https://9cf4064d-luster-lus69-preview.yamadaasuma.workers.dev) · [Analytics frame](https://c93b1a90-luster-ga4-frame.yamadaasuma.workers.dev)

Both browsers used a fresh guest session, the destination-matched Google tag served locally, and browser-intercepted collection. Settings shows the explicit On choice. The listing was saved by the demo. One page view per screen, one listing start and one listing completion were captured. No event reached Google Analytics.

| Browser | Settings | Confirmed demo listing |
| --- | --- | --- |
| Desktop Chromium | ![Settings](chromium-settings.webp) | ![Listing](chromium-listing.webp) |
| Mobile WebKit | ![Settings](webkit-settings.webp) | ![Listing](webkit-listing.webp) |
