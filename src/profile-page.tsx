import { labels } from "./i18n/labels"
import type { Display } from "./i18n/server"
// The signed-in user's wallet, coins and pulls. The wallet card and one row of coins are placeholders of the
// final size until the session and the index answer.
export function ProfilePage({ display }: { display: Display }) {
  const { copy, attrs } = labels(display)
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
        <label>
          <input type="radio" name="tab" value="pulls" />
          {copy("Pulls")}
        </label>
      </fieldset>
      <section id="p-coins" className="tab-panel" {...attrs({ "aria-label": "Your coins" })}>
        <ul className="prizes">
          {Array.from({ length: 4 }, (_, i) => (
            <li key={i} className="prize sk" />
          ))}
        </ul>
      </section>
      <section id="p-pulls" className="tab-panel" {...attrs({ "aria-label": "Your pulls" })}>
        <ul className="rows">
          {Array.from({ length: 3 }, (_, i) => (
            <li key={i} className="sk" />
          ))}
        </ul>
      </section>
    </div>
  )
}
