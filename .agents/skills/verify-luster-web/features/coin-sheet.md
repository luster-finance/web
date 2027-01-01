# Coin page and sheet

A coin has a standalone page at `/coins/NN`. The existing `/?coin=NN` link opens the sheet. Both show the coin, its chart and its **Details**, **Proof** and **Activity** tabs.

## Sub-features

- A coin's page uses the coin name as its heading and in the tab title.
- **Activity** shows indexed events and lets visitors filter them.
- The page and sheet keep the coin's details, proof and activity together. The page's back link returns to Market.
- The chart switches between **7D**, **30D** and **All**.

## How to get to it (user POV)

Choose a prize on **Market** or **Gacha** to open its page. Open `/?coin=52&lang=en` to reach the sheet for **Nerissa Dolphin Nymph**.

## Driving it with verify.ts

```sh
verify drive coin-activity.spec.ts -g 'the coin sheet keeps Activity filters operable and clears the overlay when closed' --label coin-activity
verify drive routes.spec.ts -g 'standalone coin tab and share titles use the individual name' --label coin-title
```

The Activity journey selects **Transfer** against a fixture containing only a mint and shows **No matching activity**. Closing the coin clears both overlays. The title journey checks the heading, tab title and share metadata on the standalone page.

## Gotchas

- Chart values are labeled **Demo data, not real sales**.
- The retired `/pay` route redirects to `/market`.
