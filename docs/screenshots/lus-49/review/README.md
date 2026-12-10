# Local marketplace captures

Open a thumbnail or a file in [screens](screens) at its native pixel dimensions. These WebP files come from the production build on a disposable validator. The phone layout is 390 CSS pixels wide. Some captures use a 2× device scale.

## Trade dialogs

Each transaction used a local disposable signer. The rejection returns to the same dialog. The staged wallet holds each subsequent step while Playwright captures the UI.

| Action                             | 1440 px                                                                                                                                                                                                                                                 | 390 px                                                                                                                                                                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Buy now](states-buy.webp)         | [ready](screens/1440-buy-ready.webp) · [error](screens/1440-buy-error.webp) · [sign](screens/1440-buy-sign.webp) · [send](screens/1440-buy-send.webp) · [confirm](screens/1440-buy-confirm.webp) · [done](screens/1440-buy-done.webp)                   | [ready](screens/390-buy-ready.webp) · [error](screens/390-buy-error.webp) · [sign](screens/390-buy-sign.webp) · [send](screens/390-buy-send.webp) · [confirm](screens/390-buy-confirm.webp) · [done](screens/390-buy-done.webp)                   |
| [Make offer](states-offer.webp)    | [ready](screens/1440-offer-ready.webp) · [error](screens/1440-offer-error.webp) · [sign](screens/1440-offer-sign.webp) · [send](screens/1440-offer-send.webp) · [confirm](screens/1440-offer-confirm.webp) · [done](screens/1440-offer-done.webp)       | [ready](screens/390-offer-ready.webp) · [error](screens/390-offer-error.webp) · [sign](screens/390-offer-sign.webp) · [send](screens/390-offer-send.webp) · [confirm](screens/390-offer-confirm.webp) · [done](screens/390-offer-done.webp)       |
| [List for sale](states-list.webp)  | [ready](screens/1440-list-ready.webp) · [error](screens/1440-list-error.webp) · [sign](screens/1440-list-sign.webp) · [send](screens/1440-list-send.webp) · [confirm](screens/1440-list-confirm.webp) · [done](screens/1440-list-done.webp)             | [ready](screens/390-list-ready.webp) · [error](screens/390-list-error.webp) · [sign](screens/390-list-sign.webp) · [send](screens/390-list-send.webp) · [confirm](screens/390-list-confirm.webp) · [done](screens/390-list-done.webp)             |
| [Edit price](states-edit.webp)     | [ready](screens/1440-edit-ready.webp) · [error](screens/1440-edit-error.webp) · [sign](screens/1440-edit-sign.webp) · [send](screens/1440-edit-send.webp) · [confirm](screens/1440-edit-confirm.webp) · [done](screens/1440-edit-done.webp)             | [ready](screens/390-edit-ready.webp) · [error](screens/390-edit-error.webp) · [sign](screens/390-edit-sign.webp) · [send](screens/390-edit-send.webp) · [confirm](screens/390-edit-confirm.webp) · [done](screens/390-edit-done.webp)             |
| [Accept offer](states-accept.webp) | [ready](screens/1440-accept-ready.webp) · [error](screens/1440-accept-error.webp) · [sign](screens/1440-accept-sign.webp) · [send](screens/1440-accept-send.webp) · [confirm](screens/1440-accept-confirm.webp) · [done](screens/1440-accept-done.webp) | [ready](screens/390-accept-ready.webp) · [error](screens/390-accept-error.webp) · [sign](screens/390-accept-sign.webp) · [send](screens/390-accept-send.webp) · [confirm](screens/390-accept-confirm.webp) · [done](screens/390-accept-done.webp) |

## Views and edge cases

| View              | Desktop                                       | Phone                                       |
| ----------------- | --------------------------------------------- | ------------------------------------------- |
| Buy fees expanded | [1440 px](screens/1440-buy-fees-open.webp)    | [390 px](screens/390-buy-fees-open.webp)    |
| Listings          | [1440 px](screens/1440-profile-listings.webp) | [390 px](screens/390-profile-listings.webp) |
| Received offers   | [1440 px](screens/1440-profile-received.webp) | [390 px](screens/390-profile-received.webp) |
| Made offers       | [1440 px](screens/1440-profile-made.webp)     | [390 px](screens/390-profile-made.webp)     |
| Activity          | [1440 px](screens/1440-profile-activity.webp) | [390 px](screens/390-profile-activity.webp) |
| Empty listings    | [1440 px](screens/1440-empty.webp)            | [390 px](screens/390-empty.webp)            |
| 123,456.789 SOL   | [1440 px](screens/1440-large.webp)            | [390 px](screens/390-large.webp)            |
| One lamport       | [1440 px](screens/1440-tiny.webp)             | [390 px](screens/390-tiny.webp)             |
| Long coin name    | [1440 px](screens/1440-long-detail.webp)      | [390 px](screens/390-long-detail.webp)      |
| Long dialog title | [1440 px](screens/1440-long-title.webp)       | [390 px](screens/390-long-title.webp)       |

[Trade and rendering checks](verification.md) · [Owner comparison](owner-comparison.webp) · [Edge cases](edge-cases.webp).

The baseline images were retained from the original PR capture of main at 848eb0c. Market, buyer detail and Profile have matching baseline views. Owner detail, enabled dialogs and the new Profile panels first appeared on this branch. The earlier implementation is pictured in the [original PR gallery](../).

| Screen       | Desktop baseline                                   | Desktop localnet                               | Phone baseline                                    | Phone localnet                            |
| ------------ | -------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------- | ----------------------------------------- |
| Market       | [Before](screens/before-market-desktop.webp)       | [After](screens/market-desktop.webp)           | [Before](screens/before-market-mobile.webp)       | [After](screens/market-mobile.webp)       |
| Buyer detail | [Before](screens/before-detail-buyer-desktop.webp) | [After](screens/detail-buyer-desktop.webp)     | [Before](screens/before-detail-buyer-mobile.webp) | [After](screens/detail-buyer-mobile.webp) |
| Profile      | [Before](screens/before-profile-desktop.webp)      | [After](screens/profile-listings-desktop.webp) | [Before](screens/before-profile-mobile.webp)      | [After](screens/profile-mobile.webp)      |

Owner detail at [1440 px](screens/detail-owner-desktop.webp) and [390 px](screens/detail-owner-mobile.webp). Market floor on a [phone card](screens/evidence-mobile-floor-chip.webp). Keyboard focus on the [validity chip](screens/evidence-desktop-focus-chip.webp) and [primary action](screens/evidence-desktop-focus-button.webp).

Weighted-machine snapshots show the same two prizes and unchanged declared values [before](screens/weighted-before.webp) and [after](screens/weighted-after.webp) changing the weights.

An earlier localnet run on the same title layout also drew Canareggia Mandorla Ducat #77. Open the [desktop detail](screens/previous-1440-long-detail.webp), [desktop dialog](screens/previous-1440-long-title.webp), [phone detail](screens/previous-390-long-detail.webp) or [phone dialog](screens/previous-390-long-title.webp). This capture predates the success-state spacing adjustment in `3c7d2a2`.
