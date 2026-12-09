import { Buffer } from "buffer"

import { getWallets } from "@wallet-standard/app"

import { type Coin, type Cluster, clusters, explorer } from "./catalog.ts"
import devnetReceipt from "./contracts/nft-devnet.json"
import { errorDetails } from "./errors"
import {
  checkDraw,
  classifyNftError,
  ensureIntent,
  fromHex,
  isSoldOutStatus,
  nftLabel,
  nftMessages,
  summarizeNft,
} from "./nft.ts"
import { h, ext, short } from "./ui"
import {
  supported,
  type SigningWallet,
  type WalletAccount,
  type Notice,
  type Slots,
  type Sent,
} from "./wallet-ui"

// The web3 transaction serializer and the Anchor/Umi decoders use Buffer; set it before they load.
Reflect.set(globalThis, "Buffer", globalThis.Buffer ?? Buffer)
const [{ Connection, PublicKey, SendTransactionError, Transaction }, bs58, nft] = await Promise.all(
  [
    import("@solana/web3.js"),
    import("bs58").then((m) => m.default),
    import("./contracts/coin-nft.ts"),
  ],
)
const { drawAddresses, drawInstruction, inventoryAddress, programId, readDraw, readInventory } = nft

const faucet = "https://faucet.solana.com/"

const art = (coin: Coin) =>
  h(
    "div",
    { className: "art " + coin.theme },
    h("img", {
      src: `/images/stream-${coin.id}.webp`,
      alt: `Illustrative photo of the ${coin.english} fictional coin`,
      width: 512,
      height: 512,
    }),
  )

// Demo V2: each draw mints one Metaplex Core NFT whose receipt PDA is keyed by (wallet, 16-byte request ID).
export function mountLiveNft(cluster: Cluster, slots: Slots) {
  const config = clusters[cluster]
  const chain = `solana:${cluster}` as const
  const inventory = inventoryAddress.toBase58()
  // Deployment receipts published by contracts (client/nft-devnet.json); only shown when they match this program.
  const deployment =
    cluster === devnetReceipt.cluster &&
    devnetReceipt.programId === programId.toBase58() &&
    devnetReceipt.inventory === inventory
      ? devnetReceipt
      : null
  const connection = new Connection(config.rpc, {
    commitment: "confirmed",
    disableRetryOnRateLimit: true,
  })
  const program = nft.program(connection)
  const registry = slots.machine ? getWallets() : null
  type Draw = NonNullable<Awaited<ReturnType<typeof readDraw>>>
  type Verified = ReturnType<typeof checkDraw<Draw>> & { sig?: string; requestId?: string }
  type Failed = { asset: string; serial: number; recipient: string; error: string; sig?: string }
  type Intent = import("./nft").Intent
  let view: ReturnType<typeof summarizeNft> | null = null,
    state = "loading",
    wallet: SigningWallet,
    account: WalletAccount,
    key: string
  let store: {
    intent?: Intent
    draws: Record<string, { sig: string | null; serial: number; asset: string }>
  }
  let busy: string | false = false,
    notice: Notice | null = null,
    result: Verified | null = null
  let mine: (Verified | Failed)[] | "error" | null = null

  const remember = () => {
    try {
      localStorage.setItem(key, JSON.stringify(store))
      return true
    } catch {
      return false
    }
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
      const counts = await readInventory(connection)
      if (!counts) {
        view = null
        state = "unprepared"
      } else {
        const { available } = await program.account.inventory.fetch(inventoryAddress)
        view = summarizeNft(counts, available)
        state = "ready"
      }
    } catch {
      if (!view) state = "offline"
    }
    render()
    if (account) void loadMine()
  }

  // Receipts are the on-chain history; each is re-read through readDraw so the NFT itself is verified too.
  async function verifiedReceipts(filters: Parameters<typeof program.account.drawReceipt.all>[0]) {
    const receipts = await program.account.drawReceipt.all(filters)
    const out = []
    for (const { account: r } of receipts) {
      try {
        out.push(
          checkDraw(await readDraw(connection, r.recipient, Uint8Array.from(r.requestId)), {
            // No inventory snapshot here: a receipt newer than the last refresh would wrongly fail that check.
            recipient: r.recipient.toBase58(),
            asset: r.asset.toBase58(),
          }),
        )
      } catch (error) {
        out.push({
          serial: r.serial,
          recipient: r.recipient.toBase58(),
          asset: r.asset.toBase58(),
          error: errorDetails(error).message,
        })
      }
    }
    return out.sort((a, b) => a.serial - b.serial)
  }

  async function loadMine() {
    try {
      mine = await verifiedReceipts([{ memcmp: { offset: 8, bytes: account.address } }])
    } catch {
      mine = mine ?? "error"
    }
    if (slots.mine) renderMine()
  }

  function render() {
    if (slots.machine) renderMachine()
    if (slots.lineup) renderLineup()
    if (slots.mine) renderMine()
    if (slots.ledger) void renderLedger()
    if (slots.coin) renderCoin()
  }

  function counter() {
    if (state === "loading") return h("p", { className: "count muted" }, "Loading the count…")
    if (state === "offline")
      return h(
        "p",
        { className: "count muted" },
        `Could not reach ${config.label}.`,
        h("button", { type: "button", className: "ghost", onclick: refresh }, "Reload"),
      )
    if (state === "unprepared")
      return h(
        "p",
        { className: "count muted" },
        `The Edition V2 stock is not initialized on ${config.label} yet.`,
      )
    if (!view) return h("p", {}, "Loading the count…")
    const pct = Math.round((view.remaining / view.total) * 100)
    return h(
      "div",
      { className: "count" },
      h(
        "p",
        { className: "eyebrow" },
        view.soldOut ? "SOLD OUT · DEMO V2" : "REMAINING · DEMO V2 NFT",
      ),
      h(
        "p",
        { className: "figure" },
        view.soldOut
          ? "Sold out"
          : h("span", {}, h("b", {}, String(view.remaining)), ` of ${view.total} left`),
      ),
      h(
        "div",
        {
          className: "meter",
          role: "meter",
          ariaLabel: "Coins left",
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
            `To draw, open a wallet that supports ${config.label} (Phantom, Solflare, Backpack…) in this browser.`,
          ),
        )
        return box
      }
      const select = h(
        "select",
        { ariaLabel: "Wallet to use" },
        wallets.map((w, i) => new Option(w.name, String(i))),
      )
      if (wallets.length > 1) box.append(select)
      box.append(action("Connect wallet", () => connect(wallets[Number(select.value)])))
      return box
    }
    if (view.soldOut && !store.intent) {
      box.append(h("button", { type: "button", disabled: true }, "Sold out"))
      return box
    }
    const label = store.intent
      ? "Retry the same draw"
      : result || mine?.length
        ? "Draw again for free"
        : "Draw once for free"
    box.append(action(label, draw, "primary"))
    if (store.intent?.sig)
      box.append(ext(explorer(cluster, "tx", store.intent.sig), "View the sent transaction"))
    return box
  }

  function renderMachine() {
    const status = h(
      "p",
      { className: "wallet-status", role: "status" },
      busy ? busy : (notice?.text ?? (account ? "Connected " + short(account.address) : "")),
    )
    if (notice?.kind === "noFunds") status.append(" ", ext(faucet, "Get test SOL"))
    if (notice?.tone) status.dataset.tone = notice.tone
    slots.machine?.replaceChildren(counter(), controls(), status, result ? resultCard(result) : "")
  }

  function resultCard(item: Verified) {
    return h(
      "section",
      { className: "result", ariaLabel: "Draw result" },
      h("div", { className: "plate" }, art(item.design!)),
      h(
        "div",
        {},
        h("p", { className: "eyebrow" }, `DEMO V2 · NFT ${nftLabel(item.serial)}`),
        h("h3", {}, item.name),
        h(
          "p",
          {},
          `Serial ${nftLabel(item.serial)} of ${item.design!.name} was minted to this wallet as a Metaplex Core NFT.`,
        ),
        h(
          "dl",
          { className: "facts" },
          h(
            "div",
            {},
            h("dt", {}, "NFT"),
            h("dd", {}, ext(explorer(cluster, "address", item.asset), short(item.asset))),
          ),
          h("div", {}, h("dt", {}, "Winner"), h("dd", {}, h("code", {}, short(item.recipient)))),
          h(
            "div",
            {},
            h("dt", {}, "Current owner"),
            h("dd", {}, h("code", {}, short(item.owner)), item.transferred ? " (transferred)" : ""),
          ),
          h(
            "div",
            {},
            h("dt", {}, "Metadata"),
            h(
              "dd",
              {},
              item.metadata.attributes.map((a) => `${a.trait_type}: ${a.value}`).join(" / "),
            ),
          ),
        ),
        item.sig ? ext(explorer(cluster, "tx", item.sig), "View the mint on Explorer") : "",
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
            h("span", { className: "specimen" }, `${nftLabel(coin.first)}–${nftLabel(coin.last)}`),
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
                ? h("span", {}, h("b", {}, String(remaining)), ` of ${total} left`)
                : "Sold out",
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
            ? "Loading the designs…"
            : "Counts per design appear once the Edition V2 stock loads.",
        ),
      )
  }

  function nftRow(item: Verified | Failed, withRecipient: boolean) {
    const sig =
      item.sig ?? Object.values(store?.draws ?? {}).find((d) => d.asset === item.asset)?.sig
    return h(
      "li",
      {},
      h("span", { className: "no" }, nftLabel(item.serial)),
      h(
        "span",
        { className: "what" },
        h(
          "b",
          {},
          "error" in item ? "Could not verify" : (item.design?.name ?? "Could not verify"),
        ),
        h(
          "small",
          {},
          "error" in item
            ? item.error
            : item.transferred
              ? "Transferred → " + short(item.owner)
              : "NFT " + short(item.asset),
        ),
      ),
      withRecipient ? h("code", {}, short(item.recipient)) : "",
      ext(explorer(cluster, "address", item.asset), "NFT"),
      sig ? ext(explorer(cluster, "tx", sig), "Transaction") : "",
    )
  }

  function renderMine() {
    const box = slots.mine
    if (!box) return
    if (!account)
      return box.replaceChildren(
        h("p", { className: "muted" }, "Connect a wallet to see the Edition V2 NFTs it received."),
      )
    if (mine === null)
      return box.replaceChildren(h("p", { className: "muted" }, "Loading your draws…"))
    if (mine === "error")
      return box.replaceChildren(h("p", { className: "muted" }, "Could not load your draws."))
    box.replaceChildren(
      mine.length
        ? h(
            "ol",
            { className: "draws" },
            mine.map((item) => nftRow(item, false)),
          )
        : h("p", { className: "muted" }, "No Edition V2 NFTs yet."),
    )
  }

  async function renderLedger() {
    const box = slots.ledger
    if (!box) return
    const head = h(
      "p",
      { className: "accounts" },
      ext(
        explorer(cluster, "address", inventory),
        "Edition V2 inventory account " + short(inventory),
      ),
      ext(
        explorer(cluster, "address", programId.toBase58()),
        "Program " + short(programId.toBase58()),
      ),
      deployment?.deploySignature
        ? ext(explorer(cluster, "tx", deployment.deploySignature), "Program deployment")
        : "",
      deployment?.initializeSignature
        ? ext(
            explorer(cluster, "tx", deployment.initializeSignature),
            "Initialization of the 32-coin stock",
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
            ? "Loading records…"
            : `The Edition V2 stock is not initialized on ${config.label} yet.`,
        ),
      )
    const list = h("div", {}, h("p", { className: "muted" }, "Loading minted NFTs…"))
    const sigs = h("ul", { className: "sigs" })
    box.replaceChildren(head, list, h("h3", {}, "Recent transactions"), sigs)
    try {
      const ledger = (await verifiedReceipts([])).map((item) =>
        item.asset === deployment?.asset ? { ...item, sig: deployment.drawSignature } : item,
      )
      list.replaceChildren(
        ledger.length
          ? h(
              "ol",
              { className: "draws" },
              ledger.map((item) => nftRow(item, true)),
            )
          : h("p", { className: "muted" }, "Nobody has drawn yet."),
      )
    } catch {
      list.replaceChildren(h("p", { className: "muted" }, "Could not load the minted NFTs."))
    }
    try {
      const recent = await connection.getSignaturesForAddress(inventoryAddress, { limit: 10 })
      sigs.replaceChildren(
        ...recent.map((item) =>
          h(
            "li",
            {},
            ext(explorer(cluster, "tx", item.signature), short(item.signature)),
            h("span", { className: item.err ? "bad" : "ok" }, item.err ? "Failed" : "Succeeded"),
            item.blockTime
              ? h("time", {}, new Date(item.blockTime * 1000).toLocaleString("en-US"))
              : "",
          ),
        ),
      )
    } catch {
      sigs.replaceChildren(h("li", { className: "muted" }, "Could not load the transaction list."))
    }
  }

  function renderCoin() {
    const coin = slots.coin
    if (!coin) return
    const line = view?.lineup.find((item) => item.coin.id === coin.dataset.coin)
    coin.textContent =
      state === "unprepared"
        ? "The Edition V2 stock is not initialized"
        : !line
          ? "Loading the count…"
          : line.remaining
            ? `${line.remaining} of ${line.total} left in Edition V2`
            : `All ${line.total} drawn in Edition V2 (sold out)`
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
          busy = label === "Connect wallet" ? "Connecting…" : "Working…"
          render()
          try {
            await run()
          } catch (error) {
            const kind = classifyNftError(error)
            notice = {
              kind,
              tone: "warn",
              text:
                (kind && kind in nftMessages
                  ? nftMessages[kind as keyof typeof nftMessages]
                  : undefined) ??
                "Could not finish." +
                  (errorDetails(error).message ? ` (${errorDetails(error).message})` : ""),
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
    if (!candidate) throw new Error("Choose a " + config.label + " account.")
    wallet = choice
    account = candidate
    key = ["luster-coin-nft-v2", cluster, programId.toBase58(), candidate.address].join(":")
    store = recall() ?? { draws: {} }
    store.draws ??= {}
    void loadMine()
    if (store.intent) await settle(store.intent, { quiet: true })
  }

  // Looks the intent up on chain. Returns true once it is resolved (minted, or sold out without minting).
  async function settle(intent: Intent, { quiet = false } = {}): Promise<boolean> {
    const recipient = new PublicKey(account.address)
    const requestId = fromHex(intent.requestId)
    const drawn = await readDraw(connection, recipient, requestId)
    if (drawn) {
      await refresh()
      const checked = checkDraw(drawn, {
        recipient: account.address,
        asset: drawAddresses(recipient, requestId).asset.toBase58(),
        view,
      })
      result = { ...checked, sig: intent.sig, requestId: intent.requestId }
      store.draws[intent.requestId] = {
        sig: intent.sig ?? null,
        serial: checked.serial,
        asset: checked.asset,
      }
      delete store.intent
      remember()
      notice = {
        text: `NFT ${nftLabel(checked.serial)} is minted and its owner is verified.`,
        tone: "ok",
      }
      await loadMine()
      return true
    }
    await refresh()
    if (view?.soldOut) {
      // The saved transaction may have taken the last coin itself: resolve it before discarding the intent.
      const sent = intent.sig
        ? await signatureOutcome({
            sig: intent.sig,
            lastValidBlockHeight: intent.lastValidBlockHeight ?? Infinity,
          })
        : "gone"
      if (await readDraw(connection, recipient, requestId)) return settle(intent, { quiet })
      if (sent !== "gone") {
        notice = {
          text: "Waiting for the sent transaction to confirm. Press again in a moment to check.",
        }
        return true
      }
      delete store.intent
      remember()
      notice = { kind: "soldout", tone: "warn", text: nftMessages.soldout }
      return true
    }
    if (!quiet && intent.sig) notice = { kind: "failed", tone: "warn", text: nftMessages.failed }
    return false
  }

  async function signatureOutcome({ sig, lastValidBlockHeight }: Sent) {
    const {
      value: [seen],
    } = await connection.getSignatureStatuses([sig], { searchTransactionHistory: true })
    if (seen && !seen.err && ["confirmed", "finalized"].includes(seen.confirmationStatus ?? ""))
      return "landed"
    if (seen?.err) return "gone"
    return (await connection.getBlockHeight("confirmed")) > lastValidBlockHeight
      ? "gone"
      : "pending"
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
      } catch {} // A rate limit or dropped request is retried; the intent stays saved.
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }

  async function draw() {
    if ((await connection.getGenesisHash()) !== config.genesisHash)
      throw new Error("The RPC is on a different cluster.")
    if (!wallet.accounts.some((a) => a.address === account.address && a.chains.includes(chain)))
      throw new Error("The wallet account changed. Reload the page.")
    // A previous attempt of the same intent may have landed after all: check before asking for a new signature.
    if (store.intent && (await settle(store.intent, { quiet: true }))) return
    if (!view || view.soldOut) return
    result = null
    const intent = ensureIntent(store, (bytes) => crypto.getRandomValues(bytes))
    // Without a saved request ID a reload could not retry this intent, so do not sign one.
    if (!remember())
      throw new Error(
        "This browser could not save the draw’s request ID. Check private browsing or storage settings.",
      )
    const payer = new PublicKey(account.address)
    const requestId = fromHex(intent.requestId)
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed")
    const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight }).add(
      await drawInstruction(connection, payer, requestId),
    )
    busy = "Confirm the transaction in your wallet…"
    render()
    const [signed] = await wallet.features["solana:signTransaction"].signTransaction({
      account,
      chain,
      transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }),
    })
    const back = Transaction.from(signed.signedTransaction)
    if (!back.serializeMessage().equals(tx.serializeMessage()) || !back.verifySignatures())
      throw new Error("Could not verify the wallet signature.")
    // Saved before sending, together with the request ID it carries.
    const sent = Object.assign(intent, { sig: bs58.encode(back.signature!), lastValidBlockHeight })
    remember()
    busy = "Drawing… waiting for the chain to confirm."
    render()
    try {
      await connection.sendRawTransaction(signed.signedTransaction, {
        preflightCommitment: "confirmed",
      })
    } catch (error) {
      if (error instanceof SendTransactionError) {
        // A preflight rejection was never forwarded, so this signature cannot land; the request ID stays for a retry.
        delete intent.sig
        remember()
        const kind = classifyNftError(error)
        if (kind === "alreadyDrawn" || kind === "soldout") {
          await settle(intent)
          return
        }
        if (kind) throw error
        await settle(intent)
        return
      }
      // After a network error the signature may still land; keep waiting on it.
    }
    const seen = await waitFor(sent)
    if (!seen) {
      if (!(await settle(intent, { quiet: true })))
        notice = { kind: "expired", tone: "warn", text: nftMessages.expired }
      return
    }
    if (seen.err && isSoldOutStatus(seen.err)) {
      await settle(intent)
      return
    }
    await settle(intent)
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
