# Profile

`/profile` shows the signed-in wallet, the Edition V3 coins it holds and the pulls made in this browser. Signed out, both tabs ask the visitor to sign in.

## Sub-features

- `profile-signed-out` shows `Sign in to see your coins` and `Sign in to see your pulls`.
- `profile-pulls` lists pulls recorded in this browser, with time formatted for the chosen language.
- `profile-restored` keeps a restored draw's recipient after the coin changes hands.
- `profile-row` opens a pull's result and Proof (or its coin, without a result) from anywhere on its row, with the coin name as the one keyboard target.

## How to get to it (user POV)

- Choose `Profile` in the header, or open `/profile`.

## Driving it with verify.ts

Preconditions:

- Baseline preview is healthy.
- Signed-in recipes: the test injects a Wallet Standard wallet from `e2e/wallet.ts` with a generated keypair and opens the page with `?signer=injected`. It seeds `localStorage` and routes Devnet RPC itself. Nothing is signed or sent.

- **Signed out.** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts drive routes.spec.ts -g "Profile asks a signed-out visitor to sign in" --label profile-signed-out`.
- **Restored draw (test wallet).** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts drive routes.spec.ts -g "a restored draw records the recipient even after the coin changes hands" --label profile-restored`.
- **Pull timestamp language (test wallet).** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts drive preferences.spec.ts -g "changing the language reformats an existing Profile pull timestamp" --label profile-pulls`.
- **Whole row opens the pull (test wallet).** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts drive routes.spec.ts -g "a whole Profile pull row opens its result and Proof from one keyboard target" --label profile-row`. A click (desktop) or tap (phone) on the blank middle of the row and on the tier label opens `Draw result` with Proof; Enter and Space on the coin name do the same; the row's top and bottom edges hit the same button; `Tx` stays its own link.
- **Look.** Run `bun .agents/skills/verify-luster-web/scripts/verify.ts look '/profile?lang=en' --width 1440`.

## Gotchas

- A real Privy session cannot be scripted; signed-in journeys use `?signer=injected`, which the UI labels "direct, not Privy".
- Pulls live in this browser's `localStorage` only; a fresh context has none.
