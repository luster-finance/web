# Gacha redesign (LUS-41)

> **Superseded in part by LUS-46 (2026-12-10).** The site is now two pages, Market (`/`) and Profile (`/profile`). The machine described here lives on Market; `/draw`, `/pay`, `/coins`, `/portfolio` and `/activity` redirect (see the README). The analysis and the contract notes below still apply.

Status: spec for the first implementation PR. Scope is the web app's draw and pay flows. Contract changes are
listed in [section 9](#9-contract-changes-needed) and are not part of this work.

## 1. Why

The current pages work, but they do not read as a gacha:

- `/draw` explains the transaction steps and shows four counters. It never shows what can be won, how likely
  each prize is, or what a ticket is worth on average.
- `/pay` sells a ticket for a different program (V2, which mints a new NFT on draw). That contradicts the
  product concept: prizes are NFTs that already exist and sit in a prize pool.
- The draw result is a text checklist. There is no reveal.
- Buttons use several unrelated styles; the "free draw" control on `/pay` is a small underlined link that wraps.

The concept the pages must make obvious:

1. Coin NFTs are **minted in advance** and registered as prizes in an on-chain **prize pool** (escrow).
2. The page shows **every prize**, its **drop rate** and the **expected value** of one ticket before you pay.
3. The result is decided by **on-chain randomness** (ORAO VRF) and then **revealed**.
4. Anyone can **re-check** the result afterwards.

## 2. References

Captured on 2026-12-10 (desktop, logged out). The reveal animation of both products is behind sign-in and a
paid pull, so it was not captured.

### Collector Crypt (`gacha.collectorcrypt.com`)

| Area                          | What it shows                                                                                                                                                                                                                                                               |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Machine list                  | Category chips (All, Pokemon, One Piece, Watch, Sports) and a horizontal row of machines named by category and price (`PKMN 50`, `PKMN 500`, …).                                                                                                                            |
| Prize pool                    | A grid of every card in the selected machine, sorted by value, highest first. Each card: photo, title, "Insured value", grade. The top card carries a `TOP` flag; some carry `VINTAGE` or `PRISTINE`.                                                                       |
| Machine panel (sticky, right) | Machine art, "Guaranteed Authenticity", machine name, **Expected Value** as one number, the primary button ("Sign In to Open"), a Turbo toggle, free-pack counter.                                                                                                          |
| Odds                          | "Statistics": four tiers with a value range and a chance each (Common $30–$60 80%, Uncommon 15%, Rare 4%, Epic $250+ 1%), "Big win chance 20%", and a note on where prices come from.                                                                                       |
| Buyback                       | "Instant buyback offer: 85% of value" on the panel (93% on higher machines).                                                                                                                                                                                                |
| Fairness                      | Separate docs page. ECVRF (RFC 9381): the VRF output picks the tier, then a Feistel walk over a committed Merkle pool picks the card. Both are committed on Solana and a public verifier replays them. "Your card is decided the moment you sign. Opening only reveals it." |
| Other                         | Leaderboards, League, Yolo; marketplace for pulled cards.                                                                                                                                                                                                                   |

### "ripcars" = Rip Cars (`ripcars.io`, app at `app.ripcars.io`)

The owner wrote "ripcars". It is **Rip Cars**, a Solana gacha for vaulted die-cast cars (it later added LEGO
packs under "Bricks"). It is not rip.fun and not Phygitals: the domain `ripcars.io` serves the product, its
title is "Rip Cars — Rip the pack and reveal your dream car", and crypto.news and Solana Compass cover it under
that name.

| Area                          | What it shows                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Landing                       | One promise ("Rip the pack. Reveal your dream car."), two numbers (cars in the vault, buyback %), three steps (pick, rip and reveal, vault/sell/ship), real pulls of the week, and a "The odds are on the wall" section: "Nothing is minted out of thin air. Every car sits in the vault before it is ever offered in a pack, and every probability is published before you pay." |
| Machine list                  | Horizontal tabs with pack art and price (Starter $5, Garage $20, Collector $50, Nitro $100).                                                                                                                                                                                                                                                                                      |
| Prize pool                    | Grid of every car in the pack, highest value first. Each card: tier badge (`EPIC`), a sub-badge for the collectible's own rarity mark (`STH`, `CHASE`), photo, name, series, market value. Search by name.                                                                                                                                                                        |
| Machine panel (sticky, right) | Machine art, "You are opening: Starter Pack", **"$5.3 expected per pack"** next to the name, one primary button, then **Pull odds**: tier, value range, a thin bar and the percentage (Epic 1%, Rare 4%, Uncommon 20%, Common 75%), and a "90% buyback" chip.                                                                                                                     |
| Recent pulls                  | A ticker along the bottom: thumbnail, name, tier or "Sold back", age, value.                                                                                                                                                                                                                                                                                                      |
| Prize page                    | Photo, market value, trust row (Authentic, Vaulted free, Ships home, **"Fair draw ↗ VRF-verified"**), value history, specification table, and the full activity history (vault → wallet → vault, with prices).                                                                                                                                                                    |
| Other                         | "Most Wanted" bounty list (2× buyback for the first pull of listed cars), profile/garage.                                                                                                                                                                                                                                                                                         |

### Shared information architecture

Both products use the same page for the whole decision, and it has five parts:

1. **Machine switcher**: which pool, at which price.
2. **Prize pool**: every prize, highest value first, with its tier and value.
3. **Machine panel**: name, price, expected value, the one primary button, the odds table, the buyback rate.
4. **Recent pulls**: proof that people win what is shown.
5. **Fairness**: a link from the panel and from each prize to how the result was decided and how to check it.

After the pull: a reveal, then the prize with its value and the choice to keep or sell back.

## 3. What Luster takes, changes and leaves out

| Reference pattern                            | Luster                                                                                                                                   | Reason                                                                                         |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| One page for pool + panel + odds             | **Take.** `/draw` becomes the machine page.                                                                                              | The whole decision fits on one screen.                                                         |
| Prize pool sorted by value with tier badges  | **Take.** Ten designs as cards (ten coins each), expandable to single coins.                                                             | 100 near-identical coin cards hide the structure; the design is the prize class.               |
| Expected value next to the name              | **Take.**                                                                                                                                | It is the single number that makes the odds readable.                                          |
| Odds as tier, range, bar, percentage         | **Take**, with exact counts ("10 of 97").                                                                                                | Our odds are a count of remaining coins, so the count is the honest form.                      |
| Fixed tier weights                           | **Change.** Luster's draw is uniform over the coins left in the pool, so odds move as coins leave. The page says so and shows live odds. | This is what the V3 program does. Fixed weights need a contract change (section 9).            |
| Server-run VRF with a separate verifier site | **Change.** ORAO's oracle quorum produces the randomness on chain; the browser replays the selection in the result screen.               | Already built in V3; the proof belongs next to the result.                                     |
| Recent pulls ticker                          | **Take** as a quiet list titled "Recent draws".                                                                                          | The design system forbids "Live" and hype.                                                     |
| Buyback                                      | **Leave out** of the UI.                                                                                                                 | No program supports it (section 9). A placeholder would promise something that does not exist. |
| Turbo, leaderboards, bounties, points        | **Leave out.**                                                                                                                           | Not part of the product.                                                                       |
| Dark, neon, 3D machine art                   | **Leave out.**                                                                                                                           | Luster is a white-theme brand: "private bank meets trading terminal".                          |

## 4. The model the page explains

- **Prize pool**: 100 Metaplex Core assets of collection `hMA9o44F…42Tr`, minted before any draw and held by the
  pool PDA `EUr22n9X…svsr` of program `23zgpnQB…dUzf`. `Pool.available` is a 100-bit map of the serials still in
  escrow.
- **Draw**: `request` records a receipt (queue position, inventory hash) and asks ORAO VRF for randomness in the
  same transaction. `settle` reads ORAO's 64-byte output and picks one serial **uniformly from the coins still
  in escrow**, then transfers that asset to the buyer.
- **Drop rate**: with `N` coins in escrow, every coin has probability `1/N`. A design with `k` coins left has
  `k/N`; a tier is the sum over its designs. These follow from the on-chain bitmap alone.
- **Expected value**: `sum(value of each coin in escrow) / N`. Values are **demo reference values**; the coins
  are fictional and have no market price.
- **Queue caveat**: draws settle in order. A request already in the queue will remove a coin before a new
  request settles, so the odds a buyer sees are exact only when the queue is empty. The page shows the queue
  length and says "odds at the moment of your draw are in the receipt".

### Tiers and demo values (typed fixture)

The program has no tiers and no values. The page groups the ten designs into four tiers and gives each design
a demo reference value. Both live in one typed fixture, `src/gacha/prizes.ts`, marked as demo data, and the UI
labels values as "demo value".

| Tier   | Designs (10 coins each)                           | Demo value per coin    | Share of a full pool |
| ------ | ------------------------------------------------- | ---------------------- | -------------------- |
| Grail  | Dolphin Nymph                                     | ¥2,000                 | 10%                  |
| Rare   | Laureate, Orb Solidus                             | ¥800, ¥650             | 20%                  |
| Scarce | Mandorla Ducat, Dragon Rider, Owl                 | ¥420, ¥360, ¥300       | 30%                  |
| Common | Lion Helm, Twin Pillars, Open Origin, Square Cash | ¥220, ¥180, ¥150, ¥120 | 40%                  |

Full pool: expected value ¥520 for a ¥500 ticket. Tier names are plain numismatic rarity words rather than
game words (Epic, Legendary).

## 5. Information architecture

```
/                 Home: one promise, pool summary, entry to the machine      (unchanged)
/draw             The machine: prize pool, odds, expected value, draw, reveal (rebuilt)
/draw#fairness    How the result is decided and how to check it               (section of /draw)
/pay              ¥500 ticket paid with any Solana token                      (restyled, re-framed)
/coins, /coins/NN Gallery and coin page                                       (tier and demo value added)
/portfolio        Coins you hold                                              (unchanged)
/activity         Indexed transfers                                           (unchanged)
```

Navigation labels: Draw · Gallery · Portfolio · Activity · Pay with tokens. "Draw" comes first.

## 6. Screens

### 6.1 `/draw`: the machine

Desktop (≥ 1024px): two columns. Left: prize pool and recent draws. Right, 400px: the machine panel, sticky under
the header. Below 1024px: one column with the panel first (expected value, button, drop rates), then the pool,
then recent draws. The phone layout already has a fixed tab bar, so the button is not repeated in a second bar.

| Component                     | Content                                                                                                                                                                                                                                | States                                                                                                                                                           | Data                              | Source today                                              |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | --------------------------------------------------------- |
| Page head                     | Eyebrow `EDITION V3 · SOLANA DEVNET`, title "Draw a coin", one line: "100 coins were minted in advance and sit in an on-chain prize pool. Each draw moves one of them to your wallet, chosen by verifiable randomness."                | —                                                                                                                                                                | static                            | —                                                         |
| Index status                  | "Pool read at slot 531,256,769, 2 min ago"                                                                                                                                                                                             | fresh / stale / failed                                                                                                                                           | index slot, age, error            | `/api/v3/inventory`                                       |
| Machine panel: summary        | "Edition V3 machine" · `97 of 100 in the pool` · **Expected value ¥520** "per draw, demo values" · Ticket: "Free on Devnet"                                                                                                            | loading skeleton; sold out                                                                                                                                       | available serials; fixture values | pool bitmap via index; **fixture**                        |
| Machine panel: primary button | "Draw one coin" (signed out: "Sign in to draw")                                                                                                                                                                                        | idle, needs sign-in, needs Devnet SOL, confirm in wallet, waiting for randomness, settling, resume ("Continue this draw"), sold out (disabled "All coins drawn") | session, balance, receipt         | Privy; RPC; receipt PDA                                   |
| Machine panel: secondary      | "Pay ¥500 with tokens" → `/pay`                                                                                                                                                                                                        | —                                                                                                                                                                | static                            | —                                                         |
| Drop rates                    | Row per tier: name, value range, thin bar, `10.3%`, `10 of 97`. Footnote: "Every coin left in the pool is equally likely. Rates change as coins are drawn."                                                                            | loading; queue > 0 shows "2 draws are ahead in the queue"                                                                                                        | available serials; tier map       | pool bitmap; **fixture**                                  |
| Fairness link                 | "Randomness by ORAO VRF · How to check a draw" → `#fairness`                                                                                                                                                                           | —                                                                                                                                                                | static                            | —                                                         |
| Prize pool                    | Tier sections in value order. Design card: coin photo (round crop), design name, metal and denomination, demo value, `9 of 10 left`, drop rate. Expands to the ten coins with serial, name, "In pool" or "Drawn", link to `/coins/NN`. | loading; design sold out (dimmed, "All drawn")                                                                                                                   | metadata; per-serial status       | `src/inventory/v3`; index; **fixture** for value and tier |
| Recent draws                  | Last 8 transfers out of the pool: coin thumb, name, tier, winner (short address), age, link to transaction                                                                                                                             | empty ("No draws yet"); index behind                                                                                                                             | transfers from pool               | `/api/v3/events`                                          |
| Fairness (`#fairness`)        | Four numbered facts: prizes exist before the draw; your request is queued before randomness exists; ORAO's quorum signs the randomness; the selection is a public function anyone can replay. Links: program, pool, collection, ORAO.  | —                                                                                                                                                                | static + addresses                | `clusters`, contracts client                              |

### 6.2 Reveal (inside `/draw`, replaces the panel body while a draw runs)

One stage, four beats. Motion follows the design system: slow, no bounce, `transform` and `opacity` only, and
`prefers-reduced-motion` skips straight to the result.

| Beat          | Trigger                                 | What the user sees                                                                                                           |
| ------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1. Sealed     | Request transaction confirmed           | A blank coin disc on the stage. "Your draw is in the queue. Position 1." Request transaction link.                           |
| 2. Randomness | Waiting for ORAO                        | The disc turns slowly; a thin gold ring fills. "Waiting for ORAO randomness…"                                                |
| 3. Hand-over  | Settling                                | "Transferring your coin from the pool…"                                                                                      |
| 4. Reveal     | Receipt has a serial and the replay ran | The disc flips once (800ms) to the coin photo, the Luster sweep passes over it once, then tier, name and demo value fade up. |

A reload at any beat resumes at that beat (the request ID is saved before signing; existing behaviour).

### 6.3 Result (inside `/draw`)

| Component | Content                                                                                                                                                                                                                                                                                        | Data                                      | Source today                 |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ---------------------------- |
| Prize     | Coin photo, `YOU DREW · RARE`, name, demo value, "1 of 97: this coin had a 1.03% chance"                                                                                                                                                                                                       | receipt serial, `before` bitmap           | receipt PDA; **fixture**     |
| Proof     | Three checks with pass/fail/pending marks: "Selection replayed from ORAO's output: serial 14", "On-chain owner is your wallet", "Index recorded the transfer at slot …". Expandable details: receipt, queue position, randomness account, request and transfer transactions, pool before/after | receipt, ORAO account, asset owner, index | all on chain or in the index |
| Actions   | Primary "Draw again"; secondary "View coin"; text link "Your portfolio"                                                                                                                                                                                                                        | —                                         | —                            |

### 6.4 `/pay`: the ¥500 ticket

Same payment logic as today. Changes: framing and controls.

- Head: eyebrow `PAID TICKET · SOLANA DEVNET`, title "Pay ¥500 with any token", unchanged explanation, and a
  secondary button "Free draw" in place of the wrapping underlined link.
- The pay button is the page's one primary button and uses the shared draw-button style: "Pay 0.050128 SOL and draw".
- A notice states plainly which pool the ticket draws from. Today that is the V2 paid edition, which mints the
  coin at draw time; the notice says so and links to `/draw` for the pre-minted pool. Moving the paid ticket to
  the V3 pool is section 8.
- All copy in English, including quote verdicts, errors and wallet messages.

### 6.5 Navigation, gallery, coin page

- Navigation order: Draw · Gallery · Portfolio · Activity · Pay with tokens.
- Gallery cards and the coin page show the tier and demo value from the fixture.
- Home is unchanged in the first PR.

## 7. Visual direction

Luster's design system applies unchanged (`luster-finance/lp` `docs/DESIGN.md`): Limestone `#F6F4EE` page, white
cards with `#E3DFD4` rules, Ink `#16140F` text, Newsreader headlines, Geist UI, Geist Mono labels and numbers.
White theme only. Premium here means restraint: large serif numbers, tabular figures, thin rules, round coin
photographs with a short soft shadow, and one slow moment of motion at the reveal.

**Palette additions (tier marks only)**

| Token           | Value                   | Use                                        |
| --------------- | ----------------------- | ------------------------------------------ |
| `--tier-grail`  | `#A8823A` (Luster Gold) | Grail label, bar, ring                     |
| `--tier-rare`   | `#16140F` (Ink)         | Rare label, bar                            |
| `--tier-scarce` | `#6E6A60` (Slate)       | Scarce label, bar                          |
| `--tier-common` | `#B9B4A6`               | Common bar; label stays Slate for contrast |

Tiers are told apart by label text and bar length first; colour only supports it. Gold stays under 5% of the
screen.

**The draw button**

The design system allows one primary style: Ink fill, white text, pill. Gold is never a button fill. The draw
button is that style at its largest size, so it is the only heavy object on the page:

- Height 56px (52px on mobile), full width of the panel, Geist 16px/500, label "Draw one coin".
- Ink fill `#16140F`, white text, pill radius. A small Luster mark (tilted coin) sits left of the label.
- Hover: the Luster sweep (a `#F3E3B5` band, transparent at both ends) crosses once in 450ms. Press: `scale(0.98)`.
- Focus: 2px Luster Gold ring, 5px offset.
- Busy: spinner and the current step ("Waiting for ORAO randomness…"); disabled uses Slate fill.
- Secondary ("Pay ¥500 with tokens", "Free draw", "View coin"): white fill, Ink text, `#E3DFD4` border, same
  height and radius. No underlined links for actions.

**Words**

Avoid: invest, returns, yield, profit, guaranteed, Live. "Expected value" is always followed by "demo values".
Every page keeps the footer line that the coins are fictional and nothing has monetary value.

## 8. Implementation scope of the first PR

In:

- `/draw` rebuilt as the machine page with prize pool, live drop rates, expected value, reveal, result with
  proof, recent draws and the fairness section (sections 6.1–6.3).
- Typed fixture for tiers and demo values, and pure functions for odds and expected value with unit tests.
- Shared button styles; `/pay` re-framed and restyled (6.4); navigation, gallery and coin page touches (6.5).
- English copy everywhere in the draw and pay flows.

Later, in the web repo and without contract changes:

- **Paid ticket on the V3 pool.** `request(request_id, quote)` already accepts the signed 168-byte quote and
  takes the payment atomically with the queue entry. The web server must sign quotes bound to the V3 program ID
  (`encodeInventoryQuote`) and the pay page must follow the request → settle flow. It needs a paid run on Devnet
  to verify, which this task is not allowed to send.
- A verifier page per receipt (`/draws/<receipt>`) that anyone can open, replaying the selection without a wallet.

## 9. Contract changes needed

None of these are implemented here. Each row says what the UI cannot show truthfully until the program changes.

| #   | Change                                                                                                                            | Why the UI needs it                                                                                                   | Today                                                            |
| --- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| 1   | **On-chain prize registry with tier and value per prize** (or a hash of a published prize table stored in `Pool`).                | Tiers and values come from a web fixture. Nobody can check that the table shown is the one the operator committed to. | `Pool.root` commits to asset addresses and metadata hashes only. |
| 2   | **Weighted tiers** (tier weights in the pool config; draw picks the tier by weight, then a coin within it).                       | Fixed published odds per tier, as both references have, and control over the expected value.                          | Uniform over remaining coins; odds drift as coins leave.         |
| 3   | **Odds published on chain** (the weights of #2 readable from an account, versioned).                                              | The page should read odds from the chain, and a receipt should record the odds version it was drawn under.            | Odds are derived by the page from the bitmap.                    |
| 4   | **Ticket price on chain** (price in JPY or USD in the pool config, bound into the quote).                                         | The program accepts any signed amount; "¥500" is enforced by the web server only.                                     | Quote carries mint and amount, no fiat price.                    |
| 5   | **Buyback** (signed quote, asset returns to the pool, payout from a treasury; pool bitmap re-opens the serial).                   | Both references offer instant buyback at 85–93%; it is what turns expected value into something a buyer can realise.  | Not supported. A returned coin cannot re-enter the pool.         |
| 6   | **Multiple pools or re-seeding** (pool ID in seeds, more than 100 assets, add prizes after sealing with a new inventory version). | Machine switcher (Starter, Collector…) and restocking.                                                                | One pool, sealed at 100, `u8` serials, `u128` bitmap.            |
| 7   | **Timeout or refund for a stalled request.**                                                                                      | If ORAO stops, paid tickets wait forever; the UI can only say "still waiting".                                        | No cancellation, no reroll.                                      |
| 8   | **Draw events** (Anchor events on request and settle carrying receipt, serial, bitmap before).                                    | Recent draws and the verifier could read logs instead of decoding accounts and Core transfers.                        | Index reconstructs draws from account state and Core transfers.  |

## 10. Checks

- Unit: odds and expected value from a bitmap (full pool, partly drawn, one tier exhausted, empty).
- `bun run check` (format, lint, typecheck, tests) and the build.
- Playwright, headless, desktop 1440 and mobile 390: `/draw` (signed out, pool loaded), reveal and result
  (`/draw?preview=<beat>`, development only, from the recorded first Devnet draw; nothing is sent), `/pay`,
  gallery and coin page. Before and after for each.
