import { DrawCost } from "./draw-cost"
import { solBalance } from "./edition/wallet-balance-display"
import { labels } from "./i18n/labels"
import type { Display } from "./i18n/server"

// The signed-in user's wallet, coins and pulls, rendered without the session: shared caches hold this page.
// Each panel carries the signed-out notes and placeholders of the final size. The browser shows the notes only
// once it knows the visitor is signed out (`html[data-session=out]`), so the screen a menu press draws and the
// page the router commits agree from their first frame. Profile's module then fills the panels.
export function ProfilePage({ display, rentReturns }: { display: Display; rentReturns: boolean }) {
  const { copy, attrs } = labels(display)
  // The module's sign-in button, which signs in only once the module has replaced it.
  const signIn = (
    <button type="button" className="btn btn-primary" aria-disabled="true">
      {copy("Sign in")}
    </button>
  )
  return (
    <div className="profile">
      <h1>{copy("Profile")}</h1>
      <section
        id="p-wallet"
        className="wallet-card"
        tabIndex={-1}
        {...attrs({ "aria-label": "Wallet" })}
      >
        <div className="session-out">
          <div>
            <p className="wallet-address">{copy("Not signed in")}</p>
            <p className="wallet-sub">{copy("Sign in with email, Google or a Solana wallet.")}</p>
          </div>
          {signIn}
        </div>
        <div className="session-other">
          <div className="wallet-summary">
            <p className="wallet-label">{copy("Balance")}</p>
            <p className="wallet-balance">
              <span className="sk">{solBalance(null)}</span>
            </p>
            <p className="wallet-id">
              <span className="sk">0000…0000 · Devnet</span>
            </p>
          </div>
          <div className="wallet-purchase">
            <DrawCost id="profile-draw-cost" display={display} rentReturns={rentReturns} stacked />
            <div className="wallet-actions">
              <button type="button" className="btn btn-secondary" aria-disabled="true">
                {copy("Add SOL")}
              </button>
              <a
                className="btn btn-secondary"
                href={display.linkedLocale ? "/?lang=" + display.locale : "/"}
                data-locale-path="/"
                data-free-draw=""
                aria-describedby="profile-draw-cost"
              >
                {copy("Draw now")}
              </a>
            </div>
          </div>
        </div>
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
        <div className="session-out">
          <div className="empty">
            <p>{copy("Sign in to see your coins")}</p>
            {signIn}
          </div>
        </div>
        <div className="session-other">
          <ul className="prizes" aria-hidden="true">
            {Array.from({ length: 4 }, (_, i) => (
              <li key={i}>
                <PlaceholderCoin />
              </li>
            ))}
          </ul>
        </div>
      </section>
      <section id="p-pulls" className="tab-panel" {...attrs({ "aria-label": "Your pulls" })}>
        <div className="session-out">
          <div className="empty">
            <p>{copy("Sign in to see your pulls")}</p>
            {signIn}
          </div>
        </div>
        <div className="session-other">
          <ul className="rows">
            {Array.from({ length: 3 }, (_, i) => (
              <li key={i} className="sk" />
            ))}
          </ul>
        </div>
      </section>
    </div>
  )
}

/** A coin card of Profile's list (`coinCard` in src/edition/profile.ts) with its words still to come. */
function PlaceholderCoin() {
  return (
    <div className="prize">
      <span className="tier-label">
        <span className="sk">Common</span>
      </span>
      <span className="prize-img" />
      <span className="prize-name">
        <span className="sk">Coin name</span>
      </span>
      <span className="prize-row">
        <span className="prize-left" />
        <b>
          <span className="sk">¥0,000</span>
        </b>
      </span>
    </div>
  )
}
