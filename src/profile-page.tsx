import { labels } from "./i18n/labels"
import { requestDisplay } from "./i18n/server"
// The signed-in user's wallet, coins and pulls. The wallet card and one row of coins are placeholders of the
// final size until the session and the index answer. The Listings and Offers tabs and their panels are in the
// HTML but hidden: src/edition/profile.ts shows them once the index says trading is on.
export async function ProfilePage() {
  const { copy, attrs } = labels(await requestDisplay())
  return (
    <div className="profile">
      <h1>{copy("Profile")}</h1>
      <section id="p-wallet" className="wallet-card" {...attrs({ "aria-label": "Wallet" })}>
        <div>
          <p className="wallet-address">
            <span className="sk">0000…0000 · 0.0000 SOL</span>
          </p>
          <p className="wallet-sub">
            <span className="sk">{copy("Privy embedded wallet")}</span>
          </p>
        </div>
        <span className="sk sk-pill" />
      </section>
      <fieldset className="tabs">
        <legend className="sr-only">{copy("Show")}</legend>
        <label>
          <input type="radio" name="tab" value="coins" defaultChecked />
          {copy("Coins")}
        </label>
        <label hidden>
          <input type="radio" name="tab" value="listings" />
          {copy("Listings")}
        </label>
        <label hidden>
          <input type="radio" name="tab" value="offers" />
          {copy("Offers")}
        </label>
        <label>
          <input type="radio" name="tab" value="pulls" />
          <span>{copy("Pulls")}</span>
        </label>
      </fieldset>
      <section id="p-coins" className="tab-panel" {...attrs({ "aria-label": "Your coins" })}>
        <ul className="prizes">
          {Array.from({ length: 4 }, (_, i) => (
            <li key={i} className="prize sk" />
          ))}
        </ul>
      </section>
      <section id="p-trades" className="tab-panel" {...attrs({ "aria-label": "Your trades" })} />
      <section id="p-pulls" className="tab-panel" {...attrs({ "aria-label": "Your pulls" })}>
        <ul className="rows">
          {Array.from({ length: 3 }, (_, i) => (
            <li key={i} className="sk" />
          ))}
        </ul>
      </section>
      <section
        id="p-listings"
        className="tab-panel"
        {...attrs({ "aria-label": "Your listings" })}
      />
      <section id="p-offers" className="tab-panel" {...attrs({ "aria-label": "Your offers" })} />
    </div>
  )
}
