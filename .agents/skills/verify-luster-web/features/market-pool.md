# Market prize pool

Market lists the 100 coins and shows which are available to draw. The pool data supplies the per-coin odds.

## Sub-features

- Available coins show **Draw odds: 1/N**. Coins no longer in the pool show **Drawn**.
- **In gacha** narrows the list. **Sort & filter** offers **Coin number** sorting and other controls.
- The price and network cost stay beside **Draw now**, which leads to Gacha.
- A running index prompts another read. An unavailable inventory shows **Pool unavailable** and **Retry**.

## How to get to it (user POV)

Choose **Market** in the navigation or open `/market?lang=en`.

## Driving it with verify.ts

```sh
verify drive sort-filter.spec.ts -g 'Market settings preview counts and only commit on Apply' --label market-settings
```

In **Sort & filter**, changing a metal updates the preview count while leaving the list intact. Closing the sheet discards the pending choices. Applying Gold, Silver and **Coin number** changes the shown metals and orders the cards by number. Applying **Reset** returns to 100 coins.

## Gotchas

- A regular local load can show placeholders or unavailable stock while the local index waits for public Devnet reads. [The route suite's inventory fixtures](../../../../e2e/routes.spec.ts) cover odds, stock changes and the unavailable state.
