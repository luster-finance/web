// The signed-in user's wallet, coins and pulls. The wallet card and one row of coins are placeholders of the
// final size until the session and the index answer.
export function ProfilePage() {
  return (
    <div className="profile">
      <h1>Profile</h1>
      <section id="p-wallet" className="wallet-card" aria-label="Wallet">
        <div>
          <p className="wallet-address">
            <span className="sk">0000…0000 · 0.0000 SOL</span>
          </p>
          <p className="wallet-sub">
            <span className="sk">Privy embedded wallet</span>
          </p>
        </div>
        <span className="sk sk-pill" />
      </section>
      <fieldset className="tabs">
        <legend className="sr-only">Show</legend>
        <label>
          <input type="radio" name="tab" value="coins" defaultChecked />
          Coins
        </label>
        <label>
          <input type="radio" name="tab" value="pulls" />
          Pulls
        </label>
      </fieldset>
      <section id="p-coins" className="tab-panel" aria-label="Your coins">
        <ul className="prizes">
          {Array.from({ length: 4 }, (_, i) => (
            <li key={i} className="prize sk" />
          ))}
        </ul>
      </section>
      <section id="p-pulls" className="tab-panel" aria-label="Your pulls">
        <ul className="rows">
          {Array.from({ length: 3 }, (_, i) => (
            <li key={i} className="sk" />
          ))}
        </ul>
      </section>
    </div>
  )
}
