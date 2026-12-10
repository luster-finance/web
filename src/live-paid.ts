import { Buffer } from "buffer"

import { getWallets } from "@wallet-standard/app"

import { decodeAsset } from "../worker/inventory/decode"
import { emit, receipt as analyticsReceipt } from "./analytics/browser"
import { type Cluster, clusters, explorer } from "./catalog.ts"
import { chain as network } from "./chain"
import { errorDetails } from "./errors"
import { classifyNftError, ensureIntent, fromHex, nftLabel } from "./gacha/intent.ts"
import { display, displayYen } from "./i18n/browser"
import { receiptAmount } from "./i18n/messages"
import { asset as coinOf } from "./inventory/metadata"
import {
  payConfig,
  payQuote,
  type PayConfig as Config,
  type PayOffer as Offer,
  type QuoteRequest,
} from "./pay/api"
import { decodeQuote, formatUnits } from "./pay/quote.ts"
import { h, ext, short } from "./ui"
import {
  supported,
  type SigningWallet,
  type WalletAccount,
  type Notice,
  type Sent,
} from "./wallet-ui"

Reflect.set(globalThis, "Buffer", globalThis.Buffer ?? Buffer)
const [{ Connection, PublicKey, SendTransactionError, Transaction }, bs58, paid, draw] =
  await Promise.all([
    import("@solana/web3.js"),
    import("bs58").then((m) => m.default),
    import("./contracts/payments.ts"),
    import("./contracts/inventory-draw.ts"),
  ])

const FEE_RESERVE = 0.01e9 // lamports kept aside for fees and the receipt/NFT accounts
const faucets: Record<string, string> = {
  sol: "https://faucet.solana.com/",
  usdc: "https://faucet.circle.com/",
}
const yen = (value: number) =>
  "¥" +
  (value >= 100
    ? Math.round(value).toLocaleString("en-US")
    : value >= 1
      ? value.toFixed(2)
      : value.toPrecision(3))
const usd = (value: number) =>
  "$" +
  (value >= 1e9
    ? (value / 1e9).toFixed(1) + "B"
    : value >= 1e6
      ? (value / 1e6).toFixed(1) + "M"
      : value >= 1e3
        ? (value / 1e3).toFixed(1) + "K"
        : Math.round(value))
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const utm = "?utm_source=luster&utm_medium=referral"

async function readPaidDraw(
  rpc: InstanceType<typeof Connection>,
  buyer: InstanceType<typeof PublicKey>,
  request: Uint8Array,
) {
  const address = draw.receiptAddress(buyer, request)
  const receipt = await draw.readReceipt(rpc, address)
  if (!receipt?.serial || !receipt.buyer.equals(buyer) || receipt.amount.isZero()) return null
  const asset = draw.assetAddress(receipt.serial)
  const info = await rpc.getAccountInfo(asset)
  if (!info?.owner.equals(paid.coreProgram)) throw new Error("Coin unavailable")
  const { name, owner, authority } = decodeAsset(info.data)
  if (authority.address !== draw.collectionAddress.toBase58() || authority.type !== "collection")
    throw new Error("Unexpected coin collection")
  return {
    asset: asset.toBase58(),
    name,
    owner,
    recipient: buyer.toBase58(),
    serial: receipt.serial,
    receipt: address.toBase58(),
    amount: BigInt(receipt.amount.toString()),
    paymentMint: receipt.paymentMint.toBase58(),
  }
}

type Intent = import("./gacha/intent").Intent
type PaidDraw = NonNullable<Awaited<ReturnType<typeof readPaidDraw>>>
type DisplayDraw = PaidDraw & {
  design: ReturnType<typeof coinOf>
  symbol: string
  amountText: string
  sig?: string
  ticketJpy?: number
}
// The paid ticket: priced in yen, paid in a Solana token at a CoinGecko-based quote the server signs.
export function mountLivePaid(
  cluster: Cluster,
  slots: { mine: HTMLElement; machine: HTMLElement },
) {
  const config = clusters[cluster]
  const chain = `solana:${cluster}` as const
  const connection = new Connection(network.rpc, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
  })
  const registry = getWallets()
  let setup: Config | null = null,
    setupError: string | null = null,
    tokenId = "sol",
    offer: Offer | null = null,
    offerError: string | null = null,
    loadingOffer = false
  let wallet: SigningWallet, account: WalletAccount, key: string
  let store: {
    intent?: Intent
    draws: Record<string, { sig: string | null; serial: number; asset: string; at: number }>
  }
  let balance: bigint | "error" | null = null,
    busy: string | false = false,
    notice: Notice | null = null,
    result: DisplayDraw | null = null,
    timer: ReturnType<typeof setTimeout> | undefined

  let disposed = false
  const token = () => setup?.tokens.find((t) => t.id === tokenId)
  const remember = () => {
    try {
      localStorage.setItem(key, JSON.stringify(store))
    } catch {
      throw new Error("Could not save the request. Enable browser storage to draw.")
    }
  }
  const recall = () => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "null")
    } catch {
      return null
    }
  }
  const program = draw.inventoryClient(connection)
  let chainProblem: string | null = null,
    inventory: { remaining: number; total: number } | null = null,
    mine: DisplayDraw[] | "error" | null = null
  const programReady = () =>
    !!(setup?.programId && setup?.recipient && setup?.signer && inventory?.remaining) &&
    !chainProblem

  async function load() {
    try {
      setup = await payConfig()
      setupError = null
    } catch (error) {
      setupError = errorDetails(error).message
    }
    render()
    if (!setup) return
    void requote()
    void checkChain()
  }

  // The server's signer and treasury must be the ones the program will accept, or every payment would fail.
  async function checkChain() {
    if (!setup) return
    chainProblem = null
    try {
      if (setup.programId && setup.programId !== draw.inventoryProgram.toBase58())
        chainProblem = "The server’s INVENTORY_PROGRAM_ID does not match this page’s program."
      else {
        const [onchain, counts] = await Promise.all([
          paid.readPaidConfig(connection),
          draw.readPool(connection),
        ])
        inventory = counts
          ? { total: counts.seeded, remaining: counts.seeded - counts.queue.length }
          : null
        if (!onchain) chainProblem = "The paid draw is not configured on Devnet yet."
        else if (
          onchain.quoteSigner.toBase58() !== setup.signer ||
          onchain.treasury.toBase58() !== setup.recipient
        )
          chainProblem = "The server’s signing key or recipient does not match the program config."
        else if (!inventory) chainProblem = "The pool is not initialized."
        else if (!inventory.remaining) chainProblem = "The paid stock is sold out."
      }
    } catch {
      inventory = null
      chainProblem = `Could not reach ${config.label}. Reload the page.`
    }
    render()
  }

  // Quotes without a wallet show the price and liquidity; with one, the server also signs.
  async function requote() {
    loadingOffer = true
    offerError = null
    render()
    const asked = tokenId
    try {
      const body: QuoteRequest = { token: asked, cluster }
      if (account && store?.intent && store.intent.token === asked)
        Object.assign(body, { buyer: account.address, requestId: store.intent.requestId })
      const next = await payQuote(body)
      if (asked !== tokenId) return
      offer = next
    } catch (error) {
      if (asked !== tokenId) return
      offer = null
      offerError = errorDetails(error).message
    } finally {
      if (asked === tokenId) loadingOffer = false
      render()
    }
    if (disposed) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (!busy) void requote()
    }, 60_000)
  }

  async function loadBalance() {
    balance = null
    const t = token()
    if (!account || !t?.devnet) return render()
    try {
      const owner = new PublicKey(account.address)
      if (t.devnet.native) balance = BigInt(await connection.getBalance(owner))
      else {
        const ata = paid.associatedTokenAddress(
          owner,
          new PublicKey(t.devnet.mint),
          new PublicKey(t.devnet.tokenProgram!),
        )
        const info = await connection.getTokenAccountBalance(ata).catch(() => null)
        balance = BigInt(info?.value?.amount ?? 0)
      }
    } catch {
      balance = "error"
    }
    render()
  }

  function render() {
    if (slots.machine) renderMachine()
    if (slots.mine) renderMine()
  }

  function picker() {
    return h(
      "fieldset",
      { className: "tokens" },
      h("legend", {}, "Token to pay with"),
      (setup?.tokens ?? []).map((t) =>
        h(
          "label",
          { className: "token" + (t.id === tokenId ? " on" : "") },
          h("input", {
            type: "radio",
            name: "token",
            value: t.id,
            checked: t.id === tokenId,
            disabled: !!busy || !!store?.intent?.sig,
            onchange: () => choose(t.id),
          }),
          h("b", {}, t.symbol),
          h("small", {}, t.devnet ? t.name : "Quote only"),
        ),
      ),
    )
  }

  function choose(id: string) {
    if (busy || store?.intent?.sig || id === tokenId) return
    tokenId = id
    offer = null
    notice = null
    render()
    void requote()
    void loadBalance()
  }

  function quoteCard() {
    if (offerError)
      return h(
        "div",
        { className: "quote", role: "alert" },
        h("p", { className: "warn" }, offerError),
        h(
          "button",
          { type: "button", className: "btn btn-secondary small", onclick: requote },
          "Quote again",
        ),
      )
    if (!offer)
      return h(
        "div",
        { className: "quote" },
        h("p", { className: "muted" }, "Fetching price and liquidity from CoinGecko…"),
      )
    const d = offer.display
    const verdict = d.liquidity
    const verdictBox = h(
      "div",
      { className: "verdict" },
      h("p", { className: "verdict-title" }, verdict.title),
      h(
        "ul",
        {},
        verdict.reasons.map((text) => h("li", {}, text)),
      ),
    )
    verdictBox.dataset.level = verdict.level
    return h(
      "section",
      { className: "quote" + (loadingOffer ? " stale" : ""), ariaLabel: "Quote" },
      d.source === "mock"
        ? h("p", { className: "mock" }, "Mock prices (not real CoinGecko data).")
        : "",
      h("p", { className: "quote-label" }, `One ${displayYen(d.ticketJpy)} ticket costs`),
      h("p", { className: "pay-amount" }, h("b", {}, d.amountText), " ", d.token.symbol),
      h(
        "dl",
        { className: "facts" },
        h(
          "div",
          {},
          h("dt", {}, "1 " + d.token.symbol),
          h("dd", {}, yen(d.priceJpy), h("small", {}, " market price")),
        ),
        h(
          "div",
          {},
          h("dt", {}, "Solana DEX"),
          h(
            "dd",
            {},
            yen(d.onchainPriceJpy),
            h("small", {}, ` ${(d.divergence * 100).toFixed(1)}% apart`),
          ),
        ),
        h(
          "div",
          {},
          h("dt", {}, "24h"),
          h("dd", {}, `${d.change24h >= 0 ? "+" : ""}${d.change24h.toFixed(1)}%`),
        ),
      ),
      verdictBox,
      d.pools.length
        ? h(
            "details",
            { className: "pools" },
            h("summary", {}, `Main pools (top ${d.pools.length})`),
            h(
              "ul",
              {},
              d.pools.map((p) =>
                h(
                  "li",
                  {},
                  h("span", {}, `${p.name}`),
                  h("small", {}, p.dex),
                  h("b", {}, usd(p.reserveUsd)),
                ),
              ),
            ),
            d.ignoredPools
              ? h(
                  "p",
                  { className: "muted" },
                  `${d.ignoredPools} pools with large reserves but almost no trades are ignored as likely spam.`,
                )
              : "",
          )
        : "",
      h(
        "p",
        { className: "attribution" },
        "Price data by ",
        ext("https://www.coingecko.com" + utm, "CoinGecko"),
        " · On-chain data provided by ",
        ext("https://www.geckoterminal.com" + utm, "GeckoTerminal"),
      ),
      offer.quote
        ? h(
            "p",
            { className: "muted expiry" },
            `This quote is valid until ${new Date(offer.quote.expiresAt * 1000).toLocaleTimeString("en-US")}.`,
          )
        : "",
    )
  }

  function controls() {
    const box = h("div", { className: "controls" })
    const t = token()
    if (store?.intent?.sig && account) {
      box.append(action("Retry the same draw", pay, "btn btn-primary btn-draw"))
      return box
    }
    if (!account) {
      const wallets = registry.get().filter((w): w is SigningWallet => supported(w, chain))
      if (!wallets.length)
        return (
          box.append(
            h(
              "p",
              { className: "hint" },
              `To pay, open a wallet that supports ${config.label} (Phantom, Solflare, Backpack…) in this browser.`,
            ),
          ),
          box
        )
      const select = h(
        "select",
        { ariaLabel: "Wallet to use" },
        wallets.map((w, i) => new Option(w.name, String(i))),
      )
      if (wallets.length > 1) box.append(select)
      box.append(action("Connect wallet", () => connect(wallets[Number(select.value)])))
      return box
    }
    if (!t || !offer) return box
    if (!t.devnet)
      return (
        box.append(
          h(
            "p",
            { className: "hint" },
            `${t.symbol} does not exist on Devnet, so this demo only quotes it. Choose SOL or USDC to pay.`,
          ),
        ),
        box
      )
    if (offer.display.liquidity.level === "stop")
      return (
        box.append(
          h(
            "p",
            { className: "hint" },
            "This token failed the liquidity check, so you cannot pay with it.",
          ),
        ),
        box
      )
    if (!programReady())
      return (
        box.append(
          h(
            "p",
            { className: "hint" },
            chainProblem ?? "The paid draw program is not on Devnet yet, so this is a quote only.",
          ),
        ),
        box
      )
    const amount = BigInt(offer.quote?.amount ?? offer.display.amount)
    const lacking =
      typeof balance === "bigint" && balance < amount + (t.devnet.native ? BigInt(FEE_RESERVE) : 0n)
    if (lacking && typeof balance === "bigint")
      box.append(
        h(
          "p",
          { className: "hint" },
          `Not enough ${t.symbol} (you hold ${formatUnits(balance, t.decimals)} ${t.symbol}). `,
          ext(faucets[t.id], `Get Devnet ${t.symbol}`),
        ),
      )
    const label = store.intent?.sig
      ? "Retry the same draw"
      : `Pay ${offer.display.amountText} ${t.symbol} and draw`
    box.append(action(label, pay, "btn btn-primary btn-draw", lacking))
    if (store.intent?.sig)
      box.append(ext(explorer(cluster, "tx", store.intent.sig), "View the sent transaction"))
    return box
  }

  function renderMachine() {
    if (setupError)
      return slots.machine.replaceChildren(
        h("p", { className: "warn" }, setupError),
        h(
          "button",
          { type: "button", className: "btn btn-secondary small", onclick: load },
          "Reload",
        ),
      )
    if (!setup) return slots.machine.replaceChildren(h("p", { className: "muted" }, "Loading…"))
    const problems = setup.problems.length
      ? h(
          "div",
          { className: "setup-problems", role: "alert" },
          h("p", {}, "The server is missing settings:"),
          h(
            "ul",
            {},
            setup.problems.map((text) => h("li", {}, text)),
          ),
        )
      : ""
    const status = h(
      "p",
      { className: "wallet-status", role: "status" },
      busy ? busy : (notice?.text ?? (account ? "Connected " + short(account.address) : "")),
    )
    if (notice?.tone) status.dataset.tone = notice.tone
    const left = inventory
      ? h("p", { className: "stock" }, `Paid stock ${inventory.remaining} of ${inventory.total}`)
      : ""
    slots.machine.replaceChildren(
      problems,
      left,
      picker(),
      quoteCard(),
      controls(),
      status,
      result ? resultCard(result) : "",
    )
  }

  const art = (coin: ReturnType<typeof coinOf>) =>
    h(
      "div",
      { className: "art" },
      h("img", {
        src: `/inventory/images/${coin.image}`,
        alt: `Illustrative photo of the ${coin.designName} fictional coin`,
        width: 512,
        height: 512,
      }),
    )

  // The reveal animation plays once per result, not on every re-render.
  let revealed: string | null = null
  function resultCard(item: DisplayDraw) {
    const fresh = revealed !== item.asset
    revealed = item.asset
    return h(
      "section",
      { className: "result" + (fresh ? "" : " settled"), ariaLabel: "Draw result" },
      h("div", { className: "plate" }, art(item.design!)),
      h(
        "div",
        {},
        h("p", { className: "quote-label" }, `Paid ticket · NFT ${nftLabel(item.serial)}`),
        h("h3", {}, item.name),
        h("p", {}, `${item.design.name}, transferred from the prize pool.`),
        h(
          "dl",
          { className: "facts" },
          h(
            "div",
            {},
            h("dt", {}, "Paid"),
            h(
              "dd",
              {},
              receiptAmount(`${item.amountText} ${item.symbol}`, item.ticketJpy, display()),
            ),
          ),
          h(
            "div",
            {},
            h("dt", {}, "NFT"),
            h("dd", {}, ext(explorer(cluster, "address", item.asset), short(item.asset))),
          ),
          h(
            "div",
            {},
            h("dt", {}, "Receipt"),
            h("dd", {}, ext(explorer(cluster, "address", item.receipt), short(item.receipt))),
          ),
          h(
            "div",
            {},
            h("dt", {}, "Current owner"),
            h(
              "dd",
              {},
              h("code", {}, short(item.owner)),
              item.owner !== item.recipient ? " (transferred)" : "",
            ),
          ),
        ),
        item.sig ? ext(explorer(cluster, "tx", item.sig), "View payment and draw on Explorer") : "",
      ),
    )
  }

  const symbolOf = (mint: string) => setup?.tokens.find((t) => t.devnet?.mint === mint)
  const describe = (drawn: PaidDraw) => {
    const t = symbolOf(drawn.paymentMint)
    return {
      ...drawn,
      design: coinOf(drawn.serial),
      symbol: t?.symbol ?? short(drawn.paymentMint),
      amountText: t ? formatUnits(drawn.amount, t.decimals) : drawn.amount.toString(),
    }
  }

  // The on-chain paid receipts of this wallet, each re-read with its NFT.
  async function loadMine() {
    try {
      const receipts = await program.account.receipt.all([
        { memcmp: { offset: 8, bytes: account.address } },
      ])
      const out = []
      for (const { account: r } of receipts) {
        try {
          const drawn = await readPaidDraw(connection, r.buyer, Uint8Array.from(r.requestId))
          if (drawn) out.push(describe(drawn))
        } catch {}
      }
      mine = out.sort((a, b) => a.serial - b.serial)
    } catch {
      mine = mine ?? "error"
    }
    render()
  }

  function renderMine() {
    if (!account)
      return slots.mine.replaceChildren(
        h("p", { className: "muted" }, "Connect a wallet to see them."),
      )
    if (mine === null)
      return slots.mine.replaceChildren(h("p", { className: "muted" }, "Loading records…"))
    if (mine === "error")
      return slots.mine.replaceChildren(h("p", { className: "muted" }, "Could not load records."))
    const sigOf = (asset: string) =>
      Object.values(store?.draws ?? {}).find((d) => d.asset === asset)?.sig
    slots.mine.replaceChildren(
      mine.length
        ? h(
            "ol",
            { className: "draws" },
            mine.map((item) =>
              h(
                "li",
                {},
                h("span", { className: "no" }, nftLabel(item.serial)),
                h(
                  "span",
                  { className: "what" },
                  h("b", {}, item.design?.name ?? ""),
                  h("small", {}, "Paid", ` ${item.amountText} ${item.symbol}`),
                ),
                ext(explorer(cluster, "address", item.asset), "NFT"),
                sigOf(item.asset)
                  ? ext(explorer(cluster, "tx", sigOf(item.asset)!), "Transaction")
                  : "",
              ),
            ),
          )
        : h("p", { className: "muted" }, "No paid draws yet."),
    )
  }

  function action(
    label: string,
    run: () => void | Promise<unknown>,
    cls = "btn btn-secondary",
    disabled = false,
  ) {
    return h(
      "button",
      {
        type: "button",
        className: cls,
        disabled: !!busy || disabled,
        onclick: async () => {
          if (busy) return
          notice = null
          busy = label === "Connect wallet" ? "Connecting…" : "Working…"
          render()
          try {
            await run()
          } catch (error) {
            const kind = classifyNftError(error)
            const text =
              kind === "rejected"
                ? "You cancelled the wallet signature."
                : kind === "noFunds"
                  ? "Your balance is too low, so no payment or draw happened."
                  : "Could not finish." +
                    (errorDetails(error).message ? ` (${errorDetails(error).message})` : "")
            notice = { tone: "warn", text }
          } finally {
            busy = false
            render()
          }
        },
      },
      label,
    )
  }

  async function connect(choice: SigningWallet) {
    const { accounts } = await choice.features["standard:connect"].connect()
    const candidate = accounts.find(
      (a) => a.chains.includes(chain) && a.features.includes("solana:signTransaction"),
    )
    if (!candidate) throw new Error("Choose a " + config.label + " account.")
    wallet = choice
    account = candidate
    key = ["luster-paid-ticket", cluster, setup?.programId, candidate.address].join(":")
    store = recall() ?? { draws: {} }
    store.draws ??= {}
    if (store.intent?.token) tokenId = store.intent.token
    void loadBalance()
    void loadMine()
    if (store.intent?.sig) await settle(store.intent)
    void requote()
  }

  // Everything the wallet will be asked to sign is checked against what the page showed and the server config.
  function checkQuote(signed: Extract<Offer, { payable: true }>, t: Config["tokens"][number]) {
    const fields = decodeQuote(fromB64(signed.quote.bytes))
    const problems = []
    if (fields.buyer !== account.address) problems.push("buyer")
    if (fields.programId !== setup?.programId) problems.push("program")
    if (fields.recipient !== setup?.recipient) problems.push("recipient")
    if (signed.quote.signer !== setup?.signer) problems.push("signer")
    if (fields.mint !== t.devnet?.mint) problems.push("mint")
    if (fields.amount.toString() !== signed.display.amount) problems.push("amount")
    if (Buffer.from(fields.requestId).toString("hex") !== store.intent?.requestId)
      problems.push("request ID")
    if (fields.expiresAt * 1000 < Date.now() + 15_000) problems.push("expiry")
    if (problems.length)
      throw new Error("The quote does not match what was shown: " + problems.join(", "))
    return fields
  }

  async function waitFor({ sig, lastValidBlockHeight }: Sent) {
    for (let delay = 1000; ; delay = Math.min(delay * 1.5, 5000)) {
      try {
        const {
          value: [seen],
        } = await connection.getSignatureStatuses([sig])
        if (seen?.err || ["confirmed", "finalized"].includes(seen?.confirmationStatus ?? ""))
          return seen
        if ((await connection.getBlockHeight("confirmed")) > lastValidBlockHeight) {
          const {
            value: [late],
          } = await connection.getSignatureStatuses([sig], { searchTransactionHistory: true })
          return late?.confirmationStatus ? late : null
        }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }

  // A paid receipt for this request ID means the payment and the draw both landed.
  async function settle(intent: Intent) {
    const drawn = await readPaidDraw(
      connection,
      new PublicKey(account.address),
      fromHex(intent.requestId),
    )
    if (!drawn) return false
    if (drawn.owner === drawn.recipient) analyticsReceipt("confirm", "paid_draw", intent.requestId)
    result = { ...describe(drawn), sig: intent.sig, ticketJpy: intent.ticketJpy }
    store.draws[intent.requestId] = {
      sig: intent.sig ?? null,
      serial: drawn.serial,
      asset: drawn.asset,
      at: Date.now(),
    }
    delete store.intent
    remember()
    notice = {
      tone: "ok",
      text: `Payment and draw confirmed. NFT ${nftLabel(drawn.serial)} is in this wallet.`,
    }
    void loadBalance()
    void loadMine()
    void checkChain()
    return true
  }

  // The payment is recorded when the request lands. Only that same receipt can be resumed.
  async function resume(intent: Intent) {
    const payer = new PublicKey(account.address)
    const address = draw.receiptAddress(payer, fromHex(intent.requestId))
    if (!(await draw.readReceipt(connection, address))) return false
    if (await settle(intent)) return true
    busy = "Waiting for oracle randomness…"
    render()
    await checkChain()
    const until = Date.now() + 60_000
    while (Date.now() < until) {
      if (await settle(intent)) return true
      const next = await draw.nextSettlement(connection, payer)
      if (!next) {
        await new Promise((resolve) => setTimeout(resolve, 1500))
        continue
      }
      const block = await connection.getLatestBlockhash("confirmed")
      const tx = new Transaction({ feePayer: payer, ...block }).add(next.instruction)
      const [out] = await wallet.features["solana:signTransaction"].signTransaction({
        account,
        chain,
        transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }),
      })
      const back = Transaction.from(out.signedTransaction)
      if (!back.serializeMessage().equals(tx.serializeMessage()) || !back.verifySignatures())
        throw new Error("Could not verify the wallet signature.")
      const sig = await connection.sendRawTransaction(out.signedTransaction, {
        preflightCommitment: "confirmed",
      })
      const seen = await waitFor({ sig, lastValidBlockHeight: block.lastValidBlockHeight })
      if (seen?.err && !(await settle(intent)))
        throw new Error("Settlement failed. Retry the same draw.")
    }
    notice = {
      tone: "warn",
      text: "Your payment is recorded. Retry the same draw to finish settlement.",
    }
    return true
  }

  async function pay() {
    if (network.genesisHash && (await connection.getGenesisHash()) !== network.genesisHash)
      throw new Error("The RPC is on a different cluster.")
    if (!wallet.accounts.some((a) => a.address === account.address && a.chains.includes(chain)))
      throw new Error("The wallet account changed. Reload the page.")
    if (store.intent && (await resume(store.intent))) return
    const t = token()
    if (!t?.devnet) return
    if (store.intent && store.intent.token !== t.id) delete store.intent
    result = null
    const fresh = !store.intent
    const intent = ensureIntent(store, (bytes) => crypto.getRandomValues(bytes))
    if (fresh) {
      emit("operation_start", { operation: "paid_draw", transaction_mode: "on_chain" })
      analyticsReceipt("remember", "paid_draw", intent.requestId)
    }
    intent.token = t.id
    remember()
    busy = "Building a quote from the latest CoinGecko price…"
    render()
    const signed = await payQuote({
      token: t.id,
      cluster,
      buyer: account.address,
      requestId: intent.requestId,
    })
    if (!signed.payable) {
      offer = signed
      throw new Error("You cannot pay with this token right now.")
    }
    offer = signed
    const fields = checkQuote(signed, t)
    const buyer = new PublicKey(account.address)
    const quoteBytes = fromB64(signed.quote.bytes)
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed")
    const instructions = await draw.requestInstructions(
      connection,
      buyer,
      fromHex(intent.requestId),
      {
        quote: quoteBytes,
        signature: fromB64(signed.quote.signature),
        quoteSigner: new PublicKey(signed.quote.signer),
        tokenProgram: t.devnet.tokenProgram ? new PublicKey(t.devnet.tokenProgram!) : undefined,
      },
    )
    if (!fields.buyer || !buyer.equals(new PublicKey(fields.buyer)))
      throw new Error("The quote is for a different buyer.")
    const tx = new Transaction({ feePayer: buyer, blockhash, lastValidBlockHeight }).add(
      ...instructions,
    )
    busy = `Confirm the ${signed.display.amountText} ${t.symbol} payment in your wallet…`
    render()
    const [out] = await wallet.features["solana:signTransaction"].signTransaction({
      account,
      chain,
      transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }),
    })
    const back = Transaction.from(out.signedTransaction)
    if (!back.serializeMessage().equals(tx.serializeMessage()) || !back.verifySignatures())
      throw new Error("Could not verify the wallet signature.")
    const sent = Object.assign(intent, {
      sig: bs58.encode(back.signature!),
      lastValidBlockHeight,
      amountText: signed.display.amountText,
      symbol: t.symbol,
      ticketJpy: signed.display.ticketJpy,
    })
    remember()
    busy = "Waiting for payment and draw to confirm…"
    render()
    try {
      await connection.sendRawTransaction(out.signedTransaction, {
        preflightCommitment: "confirmed",
      })
    } catch (error) {
      if (error instanceof SendTransactionError) {
        if (await resume(intent)) return
        delete intent.sig
        remember()
        throw error
      }
    }
    const seen = await waitFor(sent)
    if (await resume(intent)) return
    delete intent.sig
    remember()
    notice = {
      tone: "warn",
      text: seen?.err
        ? "The transaction failed. No payment was made. Please try again."
        : "The transaction expired. No payment was made. Please try again.",
    }
  }

  const onWallets = () => {
    if (!busy && !account) render()
  }
  document.addEventListener("luster-display", render)
  const offRegister = registry?.on("register", onWallets)
  const offUnregister = registry?.on("unregister", onWallets)
  render()
  void load()
  return () => {
    document.removeEventListener("luster-display", render)
    offRegister?.()
    offUnregister?.()
    disposed = true
    clearTimeout(timer)
  }
}
