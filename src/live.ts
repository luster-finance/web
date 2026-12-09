import { Buffer } from "buffer"

import { Connection, PublicKey, SendTransactionError, Transaction } from "@solana/web3.js"
import { getWallets } from "@wallet-standard/app"
import bs58 from "bs58"

import { type Coin, type Cluster, clusters, coinOf, explorer, serialOf } from "./catalog.ts"
import { decodeInventory, drawInstruction, inventoryAddress } from "./contracts/gacha.ts"
import { errorDetails } from "./errors"
import {
  classifyError,
  drawsOf,
  failureReason,
  messages,
  resultFromReturnData,
  summarize,
} from "./model.ts"
import {
  h,
  ext,
  short,
  supported,
  type SigningWallet,
  type WalletAccount,
  type Notice,
  type Slots,
  type Sent,
} from "./wallet-ui"

// The web3 transaction serializer uses Buffer.
Reflect.set(globalThis, "Buffer", globalThis.Buffer ?? Buffer)

const faucet = "https://faucet.solana.com/"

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

export function mountLive(cluster: Cluster, slots: Slots) {
  const config = clusters[cluster]
  const chain = `solana:${cluster}` as const
  const programId = new PublicKey(config.programId)
  const inventory = inventoryAddress(programId)
  const connection = new Connection(config.rpc, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
  })
  const registry = slots.machine ? getWallets() : null
  type Draw = { draw: number; coin: number; sig: string }
  type Pending = Sent & { count: number }
  let view: ReturnType<typeof summarize> | null = null,
    state = "loading"
  let wallet: SigningWallet,
    account: WalletAccount,
    store: { pending?: Pending; draws: Draw[] },
    key: string
  let busy: string | false = false,
    notice: Notice | null = null,
    result: Draw | null = null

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

  async function refresh() {
    try {
      const info = await connection.getAccountInfo(inventory)
      if (!info) {
        view = null
        state = "unprepared"
      } else {
        view = summarize(decodeInventory(programId, info))
        state = "ready"
      }
    } catch (error) {
      if (!view)
        state = /Invalid inventory/.test(errorDetails(error).message) ? "unprepared" : "offline"
    }
    render()
  }

  function render() {
    if (slots.machine) renderMachine()
    if (slots.lineup) renderLineup()
    if (slots.mine) renderMine()
    if (slots.ledger) void renderLedger()
    if (slots.coin) renderCoin()
  }

  function counter() {
    if (state === "loading") return h("p", { className: "count muted" }, "残数を読み込み中…")
    if (state === "offline")
      return h(
        "p",
        { className: "count muted" },
        `${config.label} に接続できませんでした。`,
        h("button", { type: "button", className: "ghost", onclick: refresh }, "再読み込み"),
      )
    if (state === "unprepared")
      return h("p", { className: "count muted" }, `${config.label} ではガチャを準備中です。`)
    if (!view) return h("p", {}, "残数を読み込み中…")
    const pct = Math.round((view.remaining / view.total) * 100)
    return h(
      "div",
      { className: "count" },
      h("p", { className: "eyebrow" }, view.soldOut ? "SOLD OUT" : "REMAINING"),
      h(
        "p",
        { className: "figure" },
        view.soldOut
          ? "完売"
          : h("span", {}, h("b", {}, String(view.remaining)), ` / ${view.total}枚`),
      ),
      h(
        "div",
        {
          className: "meter",
          role: "meter",
          ariaLabel: "残数",
          ariaValueMin: 0,
          ariaValueMax: view.total,
          ariaValueNow: view.remaining,
        },
        h("i", { style: `width:${pct}%` }),
      ),
    )
  }

  function controls() {
    const box = h("div", { className: "controls" })
    if (state !== "ready" || !view) return box
    if (!account) {
      const wallets = (registry?.get() ?? []).filter((w): w is SigningWallet => supported(w, chain))
      if (!wallets.length) {
        box.append(
          h(
            "p",
            { className: "hint" },
            `引くには ${config.label} に対応したウォレット（Phantom・Solflare・Backpack など）をこのブラウザで開いてください。`,
          ),
        )
        return box
      }
      const select = h(
        "select",
        { ariaLabel: "使用するウォレット" },
        wallets.map((w, i) => new Option(w.name, String(i))),
      )
      if (wallets.length > 1) box.append(select)
      box.append(action("ウォレットを接続", () => connect(wallets[Number(select.value)])))
      return box
    }
    if (store.pending) {
      box.append(
        action("取引の状態を確認", reconcile),
        ext(explorer(cluster, "tx", store.pending.sig), "送信した取引を見る"),
      )
      return box
    }
    if (view.soldOut) {
      box.append(h("button", { type: "button", disabled: true }, "完売しました"))
      return box
    }
    box.append(
      action(
        result || store.draws?.length ? "もう1回 無料で引く" : "無料で1回引く",
        draw,
        "primary",
      ),
    )
    return box
  }

  function renderMachine() {
    const status = h(
      "p",
      { className: "wallet-status", role: "status" },
      busy ? busy : (notice?.text ?? (account ? "接続中 " + short(account.address) : "")),
    )
    if (notice?.kind === "noFunds") status.append(" ", ext(faucet, "テストSOLを受け取る"))
    if (notice?.tone) status.dataset.tone = notice.tone
    slots.machine?.replaceChildren(counter(), controls(), status, result ? resultCard(result) : "")
  }

  function resultCard({ draw, coin, sig }: Draw) {
    const design = coinOf(coin)!
    return h(
      "section",
      { className: "result", ariaLabel: "抽選結果" },
      h("div", { className: "plate" }, art(design)),
      h(
        "div",
        {},
        h("p", { className: "eyebrow" }, `DRAW No.${draw} · WHOLE COIN`),
        h("h3", {}, design.name, " を1枚"),
        h(
          "p",
          {},
          `シリアル ${serialOf(coin)} の架空コインが、丸ごと1枚このウォレットに割り当てられました。`,
        ),
        ext(explorer(cluster, "tx", sig), "Explorerで抽選の取引を見る"),
      ),
    )
  }

  function renderLineup() {
    const list = slots.lineup
    if (!list) return
    list.replaceChildren(
      ...(view?.lineup ?? []).map(({ coin, total, remaining }) =>
        h(
          "a",
          { className: "card", href: slots.href("/shop/" + coin.id) },
          h(
            "div",
            { className: "plate" },
            h(
              "span",
              { className: "specimen" },
              `No.${String(coin.first).padStart(3, "0")}–${String(coin.last).padStart(3, "0")}`,
            ),
            art(coin),
          ),
          h(
            "div",
            { className: "caption" },
            h("div", {}, h("p", { className: "english" }, coin.english), h("h3", {}, coin.name)),
            h(
              "p",
              { className: "left" + (remaining ? "" : " none") },
              remaining
                ? h("span", {}, "残り ", h("b", {}, String(remaining)), ` / ${total}`)
                : "完売",
            ),
          ),
        ),
      ),
    )
    if (!view)
      list.append(
        h(
          "p",
          { className: "muted" },
          state === "loading"
            ? "封入候補を読み込み中…"
            : "在庫を読み込めると、図案ごとの残数を表示します。",
        ),
      )
  }

  function drawRow(item: ReturnType<typeof summarize>["draws"][number], withRecipient: boolean) {
    const sig = store?.draws?.find((d) => d.draw === item.draw)?.sig
    return h(
      "li",
      {},
      h("span", { className: "no" }, "#" + item.draw),
      h("span", { className: "what" }, h("b", {}, item.design!.name), h("small", {}, item.serial)),
      withRecipient ? h("code", {}, short(item.recipient)) : "",
      sig ? ext(explorer(cluster, "tx", sig), "取引") : "",
    )
  }

  function renderMine() {
    const box = slots.mine
    if (!box) return
    if (!account)
      return box.replaceChildren(
        h(
          "p",
          { className: "muted" },
          "ウォレットを接続すると、このウォレットが引いたコインを表示します。",
        ),
      )
    const mine = view ? drawsOf(view, account.address) : []
    box.replaceChildren(
      mine.length
        ? h(
            "ol",
            { className: "draws" },
            mine.map((item) => drawRow(item, false)),
          )
        : h("p", { className: "muted" }, "まだ引いたコインはありません。"),
    )
  }

  async function renderLedger() {
    const box = slots.ledger
    if (!box) return
    const head = h(
      "p",
      { className: "accounts" },
      ext(
        explorer(cluster, "address", inventory.toBase58()),
        "在庫アカウント " + short(inventory.toBase58()),
      ),
      ext(explorer(cluster, "address", config.programId), "プログラム " + short(config.programId)),
      config.deployment?.deploySignature
        ? ext(explorer(cluster, "tx", config.deployment.deploySignature), "プログラム配置の取引")
        : "",
      config.deployment?.initializeSignature
        ? ext(
            explorer(cluster, "tx", config.deployment.initializeSignature),
            "在庫32枚の初期化の取引",
          )
        : "",
    )
    if (!view)
      return box.replaceChildren(
        head,
        h(
          "p",
          { className: "muted" },
          state === "loading"
            ? "記録を読み込み中…"
            : `${config.label} の抽選記録はまだありません。`,
        ),
      )
    const sigs = h("ul", { className: "sigs" })
    box.replaceChildren(
      head,
      view.draws.length
        ? h(
            "ol",
            { className: "draws" },
            view.draws.map((item) => drawRow(item, true)),
          )
        : h("p", { className: "muted" }, "まだ誰も引いていません。"),
      h("h3", {}, "最近の取引"),
      sigs,
    )
    try {
      const recent = await connection.getSignaturesForAddress(inventory, { limit: 10 })
      sigs.replaceChildren(
        ...recent.map((item) =>
          h(
            "li",
            {},
            ext(explorer(cluster, "tx", item.signature), short(item.signature)),
            h("span", { className: item.err ? "bad" : "ok" }, item.err ? "失敗" : "成功"),
            item.blockTime
              ? h("time", {}, new Date(item.blockTime * 1000).toLocaleString("ja-JP"))
              : "",
          ),
        ),
      )
    } catch {
      sigs.replaceChildren(h("li", { className: "muted" }, "取引一覧を取得できませんでした。"))
    }
  }

  function renderCoin() {
    const coin = slots.coin
    if (!coin) return
    const line = view?.lineup.find((item) => item.coin.id === coin.dataset.coin)
    coin.textContent = !line
      ? "残数を読み込み中…"
      : line.remaining
        ? `封入 ${line.total}枚のうち 残り ${line.remaining}枚`
        : `封入 ${line.total}枚すべてが引かれました（完売）`
  }

  function action(label: string, run: () => void | Promise<unknown>, cls = "") {
    return h(
      "button",
      {
        type: "button",
        className: cls,
        disabled: !!busy,
        onclick: async () => {
          if (busy) return
          notice = null
          busy = label === "ウォレットを接続" ? "接続中…" : "処理中…"
          render()
          try {
            await run()
          } catch (error) {
            const kind = classifyError(error)
            notice = {
              kind,
              tone: "warn",
              text: kind
                ? messages[kind]
                : "処理を完了できませんでした。" +
                  (errorDetails(error).message ? `（${errorDetails(error).message}）` : ""),
            }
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
    key = ["luster-gacha-v1", cluster, config.programId, candidate.address].join(":")
    store = recall() ?? { draws: [] }
    if (store.pending) await reconcile()
  }

  async function finish(pending: Pending) {
    let found = null
    const tx = await connection.getTransaction(pending.sig, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    })
    found = resultFromReturnData(
      config.programId,
      (tx?.meta as { returnData?: Parameters<typeof resultFromReturnData>[1] } | null)?.returnData,
    )
    await refresh()
    if (!found)
      found = view && drawsOf(view, account.address).find((item) => item.draw === pending.count + 1)
    if (!found) throw new Error("抽選結果を読み取れませんでした。抽選記録で確認してください。")
    result = { draw: found.draw, coin: found.coin, sig: pending.sig }
    store.draws = [
      ...(store.draws ?? []).filter((d) => d.draw !== found.draw),
      { draw: found.draw, coin: found.coin, sig: pending.sig },
    ]
    delete store.pending
    remember()
    notice = { text: `第${found.draw}回の抽選を確認しました。`, tone: "ok" }
  }

  async function settleFailure(before: { count: number }) {
    delete store.pending
    remember()
    await refresh()
    const reason = view ? failureReason(before, view) : "failed"
    notice = { kind: reason, tone: "warn", text: messages[reason] }
  }

  async function reconcile() {
    const pending = store.pending
    if (!pending) return
    const {
      value: [seen],
    } = await connection.getSignatureStatuses([pending.sig], { searchTransactionHistory: true })
    if (seen?.err) return settleFailure({ count: pending.count })
    if (seen && ["confirmed", "finalized"].includes(seen.confirmationStatus ?? ""))
      return finish(pending)
    if (!seen && (await connection.getBlockHeight("confirmed")) > pending.lastValidBlockHeight) {
      delete store.pending
      remember()
      notice = { kind: "expired", tone: "warn", text: messages.expired }
      return refresh()
    }
    notice = { text: "送信した取引の確認を待っています。しばらくしてから状態を確認してください。" }
  }

  // Polls instead of subscribing, so confirmation does not depend on the RPC websocket staying up.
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
      } catch {} // A rate limit or dropped request is retried; the pending signature stays saved.
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }

  async function draw() {
    if ((await connection.getGenesisHash()) !== config.genesisHash)
      throw new Error("RPCのクラスタが一致しません。")
    if (!wallet.accounts.some((a) => a.address === account.address && a.chains.includes(chain)))
      throw new Error("ウォレットのアカウントが変わりました。ページを再読み込みしてください。")
    await refresh()
    if (!view || view.soldOut) return
    const before = { count: view.count }
    const payer = new PublicKey(account.address)
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed")
    const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight }).add(
      drawInstruction(programId, payer, before.count),
    )
    busy = "ウォレットで取引を確認してください…"
    render()
    const [signed] = await wallet.features["solana:signTransaction"].signTransaction({
      account,
      chain,
      transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }),
    })
    const back = Transaction.from(signed.signedTransaction)
    if (!back.serializeMessage().equals(tx.serializeMessage()) || !back.verifySignatures())
      throw new Error("ウォレットの署名内容を確認できません。")
    const pending = { sig: bs58.encode(back.signature!), count: before.count, lastValidBlockHeight }
    // Saved before sending: after a reload the same signature is checked, never re-signed, so one draw cannot pay out twice.
    store.pending = pending
    remember()
    busy = "抽選中…チェーンの確認を待っています。"
    render()
    try {
      await connection.sendRawTransaction(signed.signedTransaction, {
        preflightCommitment: "confirmed",
      })
    } catch (error) {
      // Only a preflight rejection proves the draw never landed; after a network error the signature may still confirm.
      if (error instanceof SendTransactionError) {
        if (classifyError(error)) {
          delete store.pending
          remember()
          throw error
        }
        return settleFailure(before)
      }
    }
    const seen = await waitFor(pending)
    if (!seen) {
      delete store.pending
      remember()
      notice = { kind: "expired", tone: "warn", text: messages.expired }
      return refresh()
    }
    if (seen.err) return settleFailure(before)
    await finish(pending)
  }

  const onWallets = () => {
    if (!busy && !account) render()
  }
  const offRegister = registry?.on("register", onWallets)
  const offUnregister = registry?.on("unregister", onWallets)
  render()
  void refresh()
  return () => {
    offRegister?.()
    offUnregister?.()
  }
}
