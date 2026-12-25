# Profile and Account

Profile shows the connected wallet, its coins, and this browser's saved pulls. Signed out, the **Coins** and **Pulls** tabs each prompt the visitor to sign in.

## Sub-features

- **Coins** and **Pulls** switch without leaving Profile.
- The header's **Account** control opens the account menu. A wallet switch or sign-out clears the previous wallet's coins.
- The wallet card shows the balance and the price and network cost beside **Add SOL** and **Draw now**. A balance that cannot be read shows **— SOL**.
- A saved pull can open its coin result and **Proof** (**抽選の証明** in Japanese) from the row.

## How to get to it (user POV)

Choose **Profile** in the navigation. Choose **Pulls** to see the history. With a session, open **Account** from the header.

## Driving it with verify.ts

```sh
verify drive routes.spec.ts -g 'Profile asks a signed-out visitor to sign in' --label profile-signed-out
verify drive wallet-shell.spec.ts -g "Profile never shows the last wallet's coins after sign-out or a wallet switch" --label profile-wallet
```

Check **Sign in to see your coins** and **Sign in to see your pulls**. The second test connects a read-only Wallet Standard fixture, navigates between Market and Profile, signs out of the fixture session, and connects as another sample wallet. Watch for the first wallet's coins clearing and only the second wallet's coins returning.

## Gotchas

- The read-only wallet fixture refuses to sign. It does not use a Privy account.
- Saved pulls are local to the browser. To see the saved result without a wallet, open **マイページの抽選履歴のProof** from the fixture catalog in [Purchase states](purchase.md).
