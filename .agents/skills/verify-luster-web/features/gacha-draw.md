# Gacha entry

Gacha (`/`) shows the Luster Coin Pack, its price and network cost, drop rates, recent pulls and the prize pool. For a signed-out visitor, **Draw now** opens Privy.

## Sub-features

- The main **Draw now** button opens sign-in with email, Google, Phantom, Solflare and more wallets.
- On a phone, a fixed bar shows the same action with the price and network cost after the panel scrolls out of view.
- The network cost above the button says **(account rent is returned later)**.
- The sign-in form accepts input before any account is created.

## How to get to it (user POV)

Open **Gacha** in the navigation. Choose **Draw now** in the panel or, on a phone, scroll down and use the fixed bar. **Draw now** on Market or a coin leads here and opens sign-in at once.

## Driving it with verify.ts

```sh
verify drive routes.spec.ts -g "signed out, Draw now opens Privy on the panel and on the phone's fixed bar" --label gacha-sign-in
verify look '/?lang=en' --width 1440 --sign-in
verify look '/?lang=en' --width 390 --sign-in
```

The test checks that `#privy-modal-content` opens from `#m-action` and, on mobile, from `#draw-bar`. The two `look` commands type a sample address into the modal without submitting. Check `emailAcceptsTyping: true` and an empty `unexpectedConsoleErrors`. See the [known Privy errors](../SKILL.md#gotchas).

## Gotchas

- Do not choose Google or a wallet in the modal. They leave the site or start a real sign-in.
- The login modal needs network access to Privy. If it is unreachable, record the URL and the failed action.
- Use [Purchase states](purchase.md) for the signed-in flow.
