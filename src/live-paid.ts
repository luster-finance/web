import { Buffer } from "buffer"

import { getWallets } from "@wallet-standard/app"

import { type Coin, type Cluster, clusters, coinOf, explorer } from "./catalog.ts"
import { errorDetails } from "./errors"
import { classifyNftError, ensureIntent, fromHex, nftLabel } from "./nft.ts"
import { decodeQuote, formatUnits } from "./pay/quote.ts"
import {
  h,
  ext,
  short,
  supported,
  type SigningWallet,
  type WalletAccount,
  type Notice,
  type Sent,
} from "./wallet-ui"

Reflect.set(globalThis, "Buffer", globalThis.Buffer ?? Buffer)
const [{ Connection, PublicKey, SendTransactionError, Transaction }, bs58, paid] =
  await Promise.all([
    import("@solana/web3.js"),
    import("bs58").then((m) => m.default),
    import("./contracts/coin-nft.ts"),
  ])

// draw_paid errors (IDL codes 6000-6013) in words a buyer can act on. Nothing is charged when they fail.
const paidErrors: Record<number, string> = {
  6000: "有料の在庫がなくなり、完売しました。",
  6012: "見積りの有効期限が切れました。",
  6013: "支払い額が足りませんでした。",
  6005: "見積りの署名者が登録と一致しません。",
  6010: "受取先が登録と一致しません。",
}
export function paidErrorText(error: unknown) {
  const text = [errorDetails(error).message, ...errorDetails(error).logs].join("\n")
  const code = Number(
    text.match(/custom program error: 0x([0-9a-f]+)/i)?.[1]
      ? parseInt(text.match(/custom program error: 0x([0-9a-f]+)/i)![1], 16)
      : text.match(/"Custom":\s*(\d+)/)?.[1],
  )
  return paidErrors[code] ?? null
}

const FEE_RESERVE = 0.01e9 // lamports kept aside for fees and the receipt/NFT accounts
const faucets: Record<string, string> = {
  sol: "https://faucet.solana.com/",
  usdc: "https://faucet.circle.com/",
}
const yen = (value: number) =>
  "¥" +
  (value >= 100
    ? Math.round(value).toLocaleString("ja-JP")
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

type Config = ReturnType<typeof import("../worker/index").config>
type Offer = Awaited<ReturnType<typeof import("../worker/quote").quote>>
type Intent = import("./nft").Intent
type PaidDraw = NonNullable<Awaited<ReturnType<typeof paid.readPaidDraw>>>
type DisplayDraw = PaidDraw & {
  design: Coin | undefined
  symbol: string
  amountText: string
  sig?: string
  ticketJpy?: number
}
function api(path: "/api/pay/config"): Promise<Config>
function api(path: "/api/pay/quote", body: object): Promise<Offer>
async function api(path: string, body?: object) {
  const response = await fetch(
    path,
    body
      ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  )
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: string; code?: string }
    throw Object.assign(
      new Error(data.error ?? `見積りサーバーに接続できませんでした（HTTP ${response.status}）。`),
      { code: data.code },
    )
  }
  return response.json()
}

// The paid ticket: priced in yen, paid in a Solana token at a CoinGecko-based quote the server signs.
export function mountLivePaid(
  cluster: Cluster,
  slots: { mine: HTMLElement; machine: HTMLElement },
) {
  const config = clusters[cluster]
  const chain = `solana:${cluster}` as const
  const connection = new Connection(config.rpc, {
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
    } catch {}
  }
  const recall = () => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "null")
    } catch {
      return null
    }
  }
  const program = paid.program(connection)
  let chainProblem: string | null = null,
    inventory: Awaited<ReturnType<typeof paid.readInventory>> = null,
    mine: DisplayDraw[] | "error" | null = null
  const programReady = () =>
    !!(setup?.programId && setup?.recipient && setup?.signer) && !chainProblem

  async function load() {
    try {
      setup = await api("/api/pay/config")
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
      if (setup.programId && setup.programId !== paid.programId.toBase58())
        chainProblem = "サーバーの PAID_PROGRAM_ID がこのページのプログラムと一致しません。"
      else {
        const [onchain, counts] = await Promise.all([
          paid.readPaidConfig(connection),
          paid.readInventory(connection, paid.paidInventoryAddress),
        ])
        inventory = counts
        if (!onchain) chainProblem = "有料抽選の設定がまだ Devnet にありません。"
        else if (
          onchain.quoteSigner.toBase58() !== setup.signer ||
          onchain.treasury.toBase58() !== setup.recipient
        )
          chainProblem = "サーバーの署名鍵か受取先が、プログラムの設定と一致しません。"
        else if (!counts?.remaining) chainProblem = "有料の在庫がなくなり、完売しました。"
      }
    } catch {
      chainProblem = `${config.label} に接続できませんでした。再読み込みしてください。`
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
      const body = { token: asked, cluster }
      if (account && store?.intent && store.intent.token === asked)
        Object.assign(body, { buyer: account.address, requestId: store.intent.requestId })
      const next = await api("/api/pay/quote", body)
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
      h("legend", {}, "払うトークン"),
      (setup?.tokens ?? []).map((t) =>
        h(
          "label",
          { className: "token" + (t.id === tokenId ? " on" : "") },
          h("input", {
            type: "radio",
            name: "token",
            value: t.id,
            checked: t.id === tokenId,
            disabled: !!busy,
            onchange: () => choose(t.id),
          }),
          h("b", {}, t.symbol),
          h("small", {}, t.devnet ? t.name : "見積りだけ"),
        ),
      ),
    )
  }

  function choose(id: string) {
    if (busy || id === tokenId) return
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
        h("button", { type: "button", className: "ghost", onclick: requote }, "もう一度見積る"),
      )
    if (!offer)
      return h(
        "div",
        { className: "quote" },
        h("p", { className: "muted" }, "CoinGecko から値段と流動性を取得しています…"),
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
      { className: "quote" + (loadingOffer ? " stale" : ""), ariaLabel: "見積り" },
      d.source === "mock"
        ? h("p", { className: "mock" }, "モック価格です（CoinGecko の実データではありません）。")
        : "",
      h("p", { className: "eyebrow" }, `¥${d.ticketJpy.toLocaleString("ja-JP")} の券 1枚`),
      h("p", { className: "pay-amount" }, h("b", {}, d.amountText), " ", d.token.symbol),
      h(
        "dl",
        { className: "facts" },
        h(
          "div",
          {},
          h("dt", {}, "1 " + d.token.symbol),
          h("dd", {}, yen(d.priceJpy), h("small", {}, " 取引所全体の値段")),
        ),
        h(
          "div",
          {},
          h("dt", {}, "Solana 上"),
          h(
            "dd",
            {},
            yen(d.onchainPriceJpy),
            h("small", {}, ` 差 ${(d.divergence * 100).toFixed(1)}%`),
          ),
        ),
        h(
          "div",
          {},
          h("dt", {}, "24時間"),
          h("dd", {}, `${d.change24h >= 0 ? "+" : ""}${d.change24h.toFixed(1)}%`),
        ),
      ),
      verdictBox,
      d.pools.length
        ? h(
            "details",
            { className: "pools" },
            h("summary", {}, `主な取引の場（上位${d.pools.length}つ）`),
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
                  `取引がほとんどないのに残高だけ大きい取引の場 ${d.ignoredPools} 件は、見かけだけの可能性があるので数えていません。`,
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
            `この見積りは ${new Date(offer.quote.expiresAt * 1000).toLocaleTimeString("ja-JP")} まで有効です。`,
          )
        : "",
    )
  }

  function controls() {
    const box = h("div", { className: "controls" })
    const t = token()
    if (!t || !offer) return box
    if (!t.devnet)
      return (
        box.append(
          h(
            "p",
            { className: "hint" },
            `${t.symbol} は Devnet にないため、このデモでは見積りだけです。払うには SOL か USDC を選んでください。`,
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
            "流動性の確認を通らなかったため、このトークンでは払えません。",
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
            chainProblem ??
              "有料抽選のプログラムがまだ Devnet に配置されていないため、今は見積りだけです。",
          ),
        ),
        box
      )
    if (!account) {
      const wallets = registry.get().filter((w): w is SigningWallet => supported(w, chain))
      if (!wallets.length)
        return (
          box.append(
            h(
              "p",
              { className: "hint" },
              `払うには ${config.label} に対応したウォレット（Phantom・Solflare・Backpack など）をこのブラウザで開いてください。`,
            ),
          ),
          box
        )
      const select = h(
        "select",
        { ariaLabel: "使用するウォレット" },
        wallets.map((w, i) => new Option(w.name, String(i))),
      )
      if (wallets.length > 1) box.append(select)
      box.append(action("ウォレットを接続", () => connect(wallets[Number(select.value)])))
      return box
    }
    const amount = BigInt(offer.quote?.amount ?? offer.display.amount)
    const lacking =
      typeof balance === "bigint" && balance < amount + (t.devnet.native ? BigInt(FEE_RESERVE) : 0n)
    if (lacking && typeof balance === "bigint")
      box.append(
        h(
          "p",
          { className: "hint" },
          `${t.symbol} が足りません（手持ち ${formatUnits(balance, t.decimals)} ${t.symbol}）。`,
          ext(faucets[t.id], `Devnet の ${t.symbol} を受け取る`),
        ),
      )
    const label = store.intent?.sig
      ? "同じ抽選を再試行"
      : `${offer.display.amountText} ${t.symbol} で1回引く`
    box.append(action(label, pay, "primary", lacking))
    if (store.intent?.sig)
      box.append(ext(explorer(cluster, "tx", store.intent.sig), "送信した取引を見る"))
    return box
  }

  function renderMachine() {
    if (setupError)
      return slots.machine.replaceChildren(
        h("p", { className: "warn" }, setupError),
        h("button", { type: "button", className: "ghost", onclick: load }, "再読み込み"),
      )
    if (!setup) return slots.machine.replaceChildren(h("p", { className: "muted" }, "読み込み中…"))
    const problems = setup.problems.length
      ? h(
          "div",
          { className: "setup-problems", role: "alert" },
          h("p", {}, "サーバーの設定が足りません:"),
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
      busy ? busy : (notice?.text ?? (account ? "接続中 " + short(account.address) : "")),
    )
    if (notice?.tone) status.dataset.tone = notice.tone
    const left = inventory
      ? h(
          "p",
          { className: "stock" },
          "有料の券の在庫 ",
          h("b", {}, String(inventory.remaining)),
          ` / ${inventory.total}枚`,
        )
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

  const art = (coin: Coin) =>
    h(
      "div",
      { className: "art " + coin.theme },
      h("img", {
        src: `/images/stream-${coin.id}.webp`,
        alt: coin.motif + "の架空コイン",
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
      { className: "result" + (fresh ? "" : " settled"), ariaLabel: "抽選結果" },
      h("div", { className: "plate" }, art(item.design!)),
      h(
        "div",
        {},
        h("p", { className: "eyebrow" }, `PAID TICKET · NFT ${nftLabel(item.serial)}`),
        h("h3", {}, item.name),
        h(
          "p",
          {},
          `${item.design!.name}の図案のシリアル ${nftLabel(item.serial)} が、Metaplex Core NFT としてこのウォレットに届きました。支払いと抽選は1つの取引で確定しています。`,
        ),
        h(
          "dl",
          { className: "facts" },
          h(
            "div",
            {},
            h("dt", {}, "支払い"),
            h(
              "dd",
              {},
              `${item.amountText} ${item.symbol}` +
                (item.ticketJpy ? `（¥${item.ticketJpy.toLocaleString("ja-JP")} の券）` : ""),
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
            h("dt", {}, "受領記録"),
            h("dd", {}, ext(explorer(cluster, "address", item.receipt), short(item.receipt))),
          ),
          h(
            "div",
            {},
            h("dt", {}, "現在の所有者"),
            h(
              "dd",
              {},
              h("code", {}, short(item.owner)),
              item.owner !== item.recipient ? "（移転済み）" : "",
            ),
          ),
        ),
        item.sig
          ? ext(explorer(cluster, "tx", item.sig), "Explorerで支払いと抽選の取引を見る")
          : "",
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
      const receipts = await program.account.paidReceipt.all([
        { memcmp: { offset: 8, bytes: account.address } },
      ])
      const out = []
      for (const { account: r } of receipts) {
        try {
          const drawn = await paid.readPaidDraw(connection, r.buyer, Uint8Array.from(r.requestId))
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
        h("p", { className: "muted" }, "ウォレットを接続すると、この券で引いた NFT を表示します。"),
      )
    if (mine === null)
      return slots.mine.replaceChildren(h("p", { className: "muted" }, "記録を読み込み中…"))
    if (mine === "error")
      return slots.mine.replaceChildren(
        h("p", { className: "muted" }, "記録を取得できませんでした。"),
      )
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
                  h("small", {}, `${item.amountText} ${item.symbol} で購入`),
                ),
                ext(explorer(cluster, "address", item.asset), "NFT"),
                sigOf(item.asset) ? ext(explorer(cluster, "tx", sigOf(item.asset)!), "取引") : "",
              ),
            ),
          )
        : h("p", { className: "muted" }, "まだ有料の券で引いていません。"),
    )
  }

  function action(label: string, run: () => void | Promise<unknown>, cls = "", disabled = false) {
    return h(
      "button",
      {
        type: "button",
        className: cls,
        disabled: !!busy || disabled,
        onclick: async () => {
          if (busy) return
          notice = null
          busy = label === "ウォレットを接続" ? "接続中…" : "処理中…"
          render()
          try {
            await run()
          } catch (error) {
            const kind = classifyNftError(error)
            const text = paidErrorText(error)
              ? paidErrorText(error) + "支払いは行われていません。"
              : kind === "rejected"
                ? "ウォレットで署名がキャンセルされました。支払いは行われていません。"
                : kind === "noFunds"
                  ? "残高が足りないため、支払いと抽選は行われませんでした。"
                  : "処理を完了できませんでした。" +
                    (errorDetails(error).message ? `（${errorDetails(error).message}）` : "")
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
    if (!candidate) throw new Error(config.label + " のアカウントを選択してください。")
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
    if (problems.length) throw new Error("見積りの内容を確認できません: " + problems.join(", "))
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
    const drawn = await paid.readPaidDraw(
      connection,
      new PublicKey(account.address),
      fromHex(intent.requestId),
    )
    if (!drawn) return false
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
      text: `支払いと抽選を確認しました。NFT ${nftLabel(drawn.serial)} がこのウォレットに届いています。`,
    }
    void loadBalance()
    void loadMine()
    void checkChain()
    return true
  }

  async function pay() {
    if ((await connection.getGenesisHash()) !== config.genesisHash)
      throw new Error("RPCのクラスタが一致しません。")
    if (!wallet.accounts.some((a) => a.address === account.address && a.chains.includes(chain)))
      throw new Error("ウォレットのアカウントが変わりました。ページを再読み込みしてください。")
    if (store.intent?.sig && (await settle(store.intent))) return
    const t = token()
    if (!t?.devnet) return
    if (store.intent && store.intent.token !== t.id) delete store.intent
    result = null
    const intent = ensureIntent(store, (bytes) => crypto.getRandomValues(bytes))
    intent.token = t.id
    remember()
    busy = "CoinGecko の最新の値段で見積りを作っています…"
    render()
    const signed = await api("/api/pay/quote", {
      token: t.id,
      cluster,
      buyer: account.address,
      requestId: intent.requestId,
    })
    if (!signed.payable) {
      offer = signed
      throw new Error("このトークンでは今は払えません。")
    }
    offer = signed
    const fields = checkQuote(signed, t)
    const buyer = new PublicKey(account.address)
    const quoteBytes = fromB64(signed.quote.bytes)
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed")
    const instructions = await paid.drawPaidInstructions(connection, {
      quote: quoteBytes,
      signature: fromB64(signed.quote.signature),
      quoteSigner: new PublicKey(signed.quote.signer),
      tokenProgram: t.devnet.tokenProgram ? new PublicKey(t.devnet.tokenProgram!) : undefined,
    })
    if (!fields.buyer || !buyer.equals(new PublicKey(fields.buyer)))
      throw new Error("見積りの購入者が一致しません。")
    const tx = new Transaction({ feePayer: buyer, blockhash, lastValidBlockHeight }).add(
      ...instructions,
    )
    busy = `ウォレットで ${signed.display.amountText} ${t.symbol} の支払いを確認してください…`
    render()
    const [out] = await wallet.features["solana:signTransaction"].signTransaction({
      account,
      chain,
      transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }),
    })
    const back = Transaction.from(out.signedTransaction)
    if (!back.serializeMessage().equals(tx.serializeMessage()) || !back.verifySignatures())
      throw new Error("ウォレットの署名内容を確認できません。")
    const sent = Object.assign(intent, {
      sig: bs58.encode(back.signature!),
      lastValidBlockHeight,
      amountText: signed.display.amountText,
      symbol: t.symbol,
      ticketJpy: signed.display.ticketJpy,
    })
    remember()
    busy = "支払いと抽選の確定を待っています…"
    render()
    try {
      await connection.sendRawTransaction(out.signedTransaction, {
        preflightCommitment: "confirmed",
      })
    } catch (error) {
      if (error instanceof SendTransactionError) {
        if (await settle(intent)) return
        delete intent.sig
        remember()
        throw error
      }
    }
    const seen = await waitFor(sent)
    if (await settle(intent)) return
    delete intent.sig
    remember()
    notice = {
      tone: "warn",
      text: seen?.err
        ? "取引が失敗しました。支払いは行われていません。もう一度お試しください。"
        : "取引の有効期限が切れました。支払いは行われていません。もう一度お試しください。",
    }
  }

  const onWallets = () => {
    if (!busy && !account) render()
  }
  const offRegister = registry?.on("register", onWallets)
  const offUnregister = registry?.on("unregister", onWallets)
  render()
  void load()
  return () => {
    offRegister?.()
    offUnregister?.()
    disposed = true
    clearTimeout(timer)
  }
}
