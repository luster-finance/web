import { getWallets } from '@wallet-standard/app'
import { Buffer } from 'buffer'
import { clusters, explorer } from './catalog.js'
import devnetReceipt from './contracts/nft-devnet.json'
import { checkDraw, classifyNftError, ensureIntent, fromHex, isSoldOutStatus, nftLabel, nftMessages, summarizeNft } from './nft.js'

// The web3 transaction serializer and the Anchor/Umi decoders use Buffer; set it before they load.
globalThis.Buffer ??= Buffer
const [{ Connection, PublicKey, SendTransactionError, Transaction }, { Program }, bs58, nft, idl] = await Promise.all([
  import('@solana/web3.js'), import('@anchor-lang/core'), import('bs58').then(m => m.default),
  import('./contracts/coin-nft.mjs'), import('./contracts/idl/coin_draw.json').then(m => m.default),
])
const { drawAddresses, drawInstruction, inventoryAddress, programId, readDraw, readInventory } = nft

const faucet = 'https://faucet.solana.com/'
const supported = (wallet, chain) => wallet.chains.includes(chain) && wallet.features['standard:connect'] && wallet.features['solana:signTransaction']
const short = value => value.slice(0, 4) + '…' + value.slice(-4)

function h(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children.flat().filter(child => child != null && child !== false))
  return node
}
const ext = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer', className: 'ext' }, text, h('span', { ariaHidden: 'true' }, ' ↗'))
const art = coin => h('div', { className: 'art ' + coin.theme },
  h('img', { src: `/images/stream-${coin.id}.webp`, alt: coin.motif + 'の架空コイン', width: 512, height: 512 }))

// Demo V2: each draw mints one Metaplex Core NFT whose receipt PDA is keyed by (wallet, 16-byte request ID).
export function mountLiveNft(cluster, slots) {
  const config = clusters[cluster]
  const chain = 'solana:' + cluster
  const inventory = inventoryAddress.toBase58()
  // Deployment receipts published by contracts (client/nft-devnet.json); only shown when they match this program.
  const deployment = cluster === devnetReceipt.cluster && devnetReceipt.programId === programId.toBase58() && devnetReceipt.inventory === inventory ? devnetReceipt : null
  const connection = new Connection(config.rpc, { commitment: 'confirmed', disableRetryOnRateLimit: true })
  const program = new Program(idl, { connection })
  const registry = slots.machine ? getWallets() : null
  let view = null, state = 'loading', wallet, account, store, key, busy = false, notice = null, result = null
  let mine = null, ledger = null

  const remember = () => { try { localStorage.setItem(key, JSON.stringify(store)); return true } catch { return false } }
  const recall = () => { try { return JSON.parse(localStorage.getItem(key)) } catch { return null } }

  async function refresh() {
    try {
      const counts = await readInventory(connection)
      if (!counts) { view = null; state = 'unprepared' }
      else {
        const { available } = await program.account.inventory.fetch(inventoryAddress)
        view = summarizeNft(counts, available)
        state = 'ready'
      }
    } catch { if (!view) state = 'offline' }
    render()
    if (account) loadMine()
  }

  // Receipts are the on-chain history; each is re-read through readDraw so the NFT itself is verified too.
  async function verifiedReceipts(filters) {
    const receipts = await program.account.drawReceipt.all(filters)
    const out = []
    for (const { account: r } of receipts) {
      try { out.push(checkDraw(await readDraw(connection, r.recipient, Uint8Array.from(r.requestId)), {
        // No inventory snapshot here: a receipt newer than the last refresh would wrongly fail that check.
        recipient: r.recipient.toBase58(), asset: r.asset.toBase58(),
      })) } catch (error) { out.push({ serial: r.serial, recipient: r.recipient.toBase58(), asset: r.asset.toBase58(), error: error.message }) }
    }
    return out.sort((a, b) => a.serial - b.serial)
  }

  async function loadMine() {
    try { mine = await verifiedReceipts([{ memcmp: { offset: 8, bytes: account.address } }]) } catch { mine = mine ?? 'error' }
    if (slots.mine) renderMine()
  }

  function render() {
    if (slots.machine) renderMachine()
    if (slots.lineup) renderLineup()
    if (slots.mine) renderMine()
    if (slots.ledger) renderLedger()
    if (slots.coin) renderCoin()
  }

  function counter() {
    if (state === 'loading') return h('p', { className: 'count muted' }, '残数を読み込み中…')
    if (state === 'offline') return h('p', { className: 'count muted' }, `${config.label} に接続できませんでした。`,
      h('button', { type: 'button', className: 'ghost', onclick: refresh }, '再読み込み'))
    if (state === 'unprepared') return h('p', { className: 'count muted' }, `${config.label} では Demo V2 の在庫がまだ初期化されていません。`)
    const pct = Math.round(view.remaining / view.total * 100)
    return h('div', { className: 'count' },
      h('p', { className: 'eyebrow' }, view.soldOut ? 'SOLD OUT · DEMO V2' : 'REMAINING · DEMO V2 NFT'),
      h('p', { className: 'figure' }, view.soldOut ? '完売' : h('span', {}, h('b', {}, String(view.remaining)), ` / ${view.total}枚`)),
      h('div', { className: 'meter', role: 'meter', ariaLabel: '残数', ariaValueMin: 0, ariaValueMax: view.total, ariaValueNow: view.remaining },
        h('i', { style: `width:${pct}%` })))
  }

  function controls() {
    const box = h('div', { className: 'controls' })
    if (state !== 'ready') return box
    if (!account) {
      const wallets = registry.get().filter(w => supported(w, chain))
      if (!wallets.length) {
        box.append(h('p', { className: 'hint' }, `引くには ${config.label} に対応したウォレット（Phantom・Solflare・Backpack など）をこのブラウザで開いてください。`))
        return box
      }
      const select = h('select', { ariaLabel: '使用するウォレット' }, wallets.map((w, i) => new Option(w.name, String(i))))
      if (wallets.length > 1) box.append(select)
      box.append(action('ウォレットを接続', () => connect(wallets[Number(select.value)])))
      return box
    }
    if (view.soldOut && !store.intent) {
      box.append(h('button', { type: 'button', disabled: true }, '完売しました'))
      return box
    }
    const label = store.intent ? '同じ抽選を再試行' : result || mine?.length ? 'もう1回 無料で引く' : '無料で1回引く'
    box.append(action(label, draw, 'primary'))
    if (store.intent?.sig) box.append(ext(explorer(cluster, 'tx', store.intent.sig), '送信した取引を見る'))
    return box
  }

  function renderMachine() {
    const status = h('p', { className: 'wallet-status', role: 'status' }, busy ? busy : notice?.text ?? (account ? '接続中 ' + short(account.address) : ''))
    if (notice?.kind === 'noFunds') status.append(' ', ext(faucet, 'テストSOLを受け取る'))
    if (notice?.tone) status.dataset.tone = notice.tone
    slots.machine.replaceChildren(counter(), controls(), status, result ? resultCard(result) : '')
  }

  function resultCard(item) {
    return h('section', { className: 'result', ariaLabel: '抽選結果' },
      h('div', { className: 'plate' }, art(item.design)),
      h('div', {},
        h('p', { className: 'eyebrow' }, `DEMO V2 · NFT ${nftLabel(item.serial)}`),
        h('h3', {}, item.name),
        h('p', {}, `${item.design.name}の図案のシリアル ${nftLabel(item.serial)} が、Metaplex Core NFT としてこのウォレットに発行されました。`),
        h('dl', { className: 'facts' },
          h('div', {}, h('dt', {}, 'NFT'), h('dd', {}, ext(explorer(cluster, 'address', item.asset), short(item.asset)))),
          h('div', {}, h('dt', {}, '当選者'), h('dd', {}, h('code', {}, short(item.recipient)))),
          h('div', {}, h('dt', {}, '現在の所有者'), h('dd', {}, h('code', {}, short(item.owner)), item.transferred ? '（移転済み）' : '')),
          h('div', {}, h('dt', {}, 'メタデータ'), h('dd', {}, item.metadata.attributes.map(a => `${a.trait_type}: ${a.value}`).join(' / ')))),
        item.sig ? ext(explorer(cluster, 'tx', item.sig), 'Explorerで発行の取引を見る') : ''))
  }

  function renderLineup() {
    const list = slots.lineup
    list.replaceChildren(...(view?.lineup ?? []).map(({ coin, total, remaining }) =>
      h('a', { className: 'card', href: slots.href('/shop/' + coin.id) },
        h('div', { className: 'plate' }, h('span', { className: 'specimen' }, `${nftLabel(coin.first)}–${nftLabel(coin.last)}`), art(coin)),
        h('div', { className: 'caption' },
          h('div', {}, h('p', { className: 'english' }, coin.english), h('h3', {}, coin.name)),
          h('p', { className: 'left' + (remaining ? '' : ' none') }, remaining ? h('span', {}, '残り ', h('b', {}, String(remaining)), ` / ${total}`) : '完売')))))
    if (!view) list.append(h('p', { className: 'muted' }, state === 'loading' ? '封入候補を読み込み中…' : 'Demo V2 の在庫を読み込めると、図案ごとの残数を表示します。'))
  }

  function nftRow(item, withRecipient) {
    const sig = item.sig ?? Object.values(store?.draws ?? {}).find(d => d.asset === item.asset)?.sig
    return h('li', {},
      h('span', { className: 'no' }, nftLabel(item.serial)),
      h('span', { className: 'what' }, h('b', {}, item.design?.name ?? '照合できません'),
        h('small', {}, item.error ? item.error : item.transferred ? '移転済み → ' + short(item.owner) : 'NFT ' + short(item.asset))),
      withRecipient ? h('code', {}, short(item.recipient)) : '',
      ext(explorer(cluster, 'address', item.asset), 'NFT'),
      sig ? ext(explorer(cluster, 'tx', sig), '取引') : '')
  }

  function renderMine() {
    const box = slots.mine
    if (!account) return box.replaceChildren(h('p', { className: 'muted' }, 'ウォレットを接続すると、このウォレットが Demo V2 で受け取った NFT を表示します。'))
    if (mine === null) return box.replaceChildren(h('p', { className: 'muted' }, '獲得履歴を読み込み中…'))
    if (mine === 'error') return box.replaceChildren(h('p', { className: 'muted' }, '獲得履歴を取得できませんでした。'))
    box.replaceChildren(mine.length
      ? h('ol', { className: 'draws' }, mine.map(item => nftRow(item, false)))
      : h('p', { className: 'muted' }, 'まだ Demo V2 の NFT はありません。'))
  }

  async function renderLedger() {
    const box = slots.ledger
    const head = h('p', { className: 'accounts' },
      ext(explorer(cluster, 'address', inventory), 'Demo V2 在庫アカウント ' + short(inventory)),
      ext(explorer(cluster, 'address', programId.toBase58()), 'プログラム ' + short(programId.toBase58())),
      deployment?.deploySignature ? ext(explorer(cluster, 'tx', deployment.deploySignature), 'プログラム配置の取引') : '',
      deployment?.initializeSignature ? ext(explorer(cluster, 'tx', deployment.initializeSignature), '在庫32枚の初期化の取引') : '')
    if (!view) return box.replaceChildren(head, h('p', { className: 'muted' }, state === 'loading' ? '記録を読み込み中…' : `${config.label} では Demo V2 の在庫がまだ初期化されていません。`))
    const list = h('div', {}, h('p', { className: 'muted' }, '発行済み NFT を読み込み中…'))
    const sigs = h('ul', { className: 'sigs' })
    box.replaceChildren(head, list, h('h3', {}, '最近の取引'), sigs)
    try {
      ledger = (await verifiedReceipts([])).map(item => item.asset === deployment?.asset ? { ...item, sig: deployment.drawSignature } : item)
      list.replaceChildren(ledger.length ? h('ol', { className: 'draws' }, ledger.map(item => nftRow(item, true))) : h('p', { className: 'muted' }, 'まだ誰も引いていません。'))
    } catch { list.replaceChildren(h('p', { className: 'muted' }, '発行済み NFT を取得できませんでした。')) }
    try {
      const recent = await connection.getSignaturesForAddress(inventoryAddress, { limit: 10 })
      sigs.replaceChildren(...recent.map(item => h('li', {}, ext(explorer(cluster, 'tx', item.signature), short(item.signature)),
        h('span', { className: item.err ? 'bad' : 'ok' }, item.err ? '失敗' : '成功'),
        item.blockTime ? h('time', {}, new Date(item.blockTime * 1000).toLocaleString('ja-JP')) : '')))
    } catch { sigs.replaceChildren(h('li', { className: 'muted' }, '取引一覧を取得できませんでした。')) }
  }

  function renderCoin() {
    const line = view?.lineup.find(item => item.coin.id === slots.coin.dataset.coin)
    slots.coin.textContent = state === 'unprepared' ? 'Demo V2 の在庫は未初期化です'
      : !line ? '残数を読み込み中…' : line.remaining ? `Demo V2 封入 ${line.total}枚のうち 残り ${line.remaining}枚` : `Demo V2 封入 ${line.total}枚すべてが引かれました（完売）`
  }

  function action(label, run, cls = '') {
    return h('button', { type: 'button', className: cls, disabled: !!busy, onclick: async () => {
      if (busy) return
      notice = null
      busy = label === 'ウォレットを接続' ? '接続中…' : '処理中…'
      render()
      try { await run() }
      catch (error) {
        const kind = classifyNftError(error)
        notice = { kind, tone: 'warn', text: nftMessages[kind] ?? '処理を完了できませんでした。' + (error?.message ? `（${error.message}）` : '') }
      } finally { busy = false; render() }
    } }, label)
  }

  async function connect(choice) {
    const { accounts } = await choice.features['standard:connect'].connect()
    const candidate = accounts.find(a => a.chains.includes(chain) && a.features.includes('solana:signTransaction'))
    if (!candidate) throw new Error(config.label + ' のアカウントを選択してください。')
    wallet = choice
    account = candidate
    key = ['luster-coin-nft-v2', cluster, programId.toBase58(), candidate.address].join(':')
    store = recall() ?? { draws: {} }
    store.draws ??= {}
    loadMine()
    if (store.intent) await settle(store.intent, { quiet: true })
  }

  // Looks the intent up on chain. Returns true once it is resolved (minted, or sold out without minting).
  async function settle(intent, { quiet = false } = {}) {
    const recipient = new PublicKey(account.address)
    const requestId = fromHex(intent.requestId)
    const drawn = await readDraw(connection, recipient, requestId)
    if (drawn) {
      await refresh()
      const checked = checkDraw(drawn, { recipient: account.address, asset: drawAddresses(recipient, requestId).asset.toBase58(), view })
      result = { ...checked, sig: intent.sig, requestId: intent.requestId }
      store.draws[intent.requestId] = { sig: intent.sig ?? null, serial: checked.serial, asset: checked.asset }
      delete store.intent
      remember()
      notice = { text: `NFT ${nftLabel(checked.serial)} の発行と所有者を確認しました。`, tone: 'ok' }
      await loadMine()
      return true
    }
    await refresh()
    if (view?.soldOut) {
      // The saved transaction may have taken the last coin itself: resolve it before discarding the intent.
      const sent = intent.sig ? await signatureOutcome(intent) : 'gone'
      if (await readDraw(connection, recipient, requestId)) return settle(intent, { quiet })
      if (sent !== 'gone') {
        notice = { text: '送信した取引の確認を待っています。しばらくしてから、もう一度押して確認してください。' }
        return true
      }
      delete store.intent
      remember()
      notice = { kind: 'soldout', tone: 'warn', text: nftMessages.soldout }
      return true
    }
    if (!quiet && intent.sig) notice = { kind: 'failed', tone: 'warn', text: nftMessages.failed }
    return false
  }

  async function signatureOutcome({ sig, lastValidBlockHeight }) {
    const { value: [seen] } = await connection.getSignatureStatuses([sig], { searchTransactionHistory: true })
    if (seen && !seen.err && ['confirmed', 'finalized'].includes(seen.confirmationStatus)) return 'landed'
    if (seen?.err) return 'gone'
    return await connection.getBlockHeight('confirmed') > lastValidBlockHeight ? 'gone' : 'pending'
  }

  // Polls instead of subscribing, so confirmation does not depend on the RPC websocket staying up.
  async function waitFor({ sig, lastValidBlockHeight }) {
    for (let delay = 1000; ; delay = Math.min(delay * 1.5, 5000)) {
      try {
        const { value: [seen] } = await connection.getSignatureStatuses([sig])
        if (seen?.err || ['confirmed', 'finalized'].includes(seen?.confirmationStatus)) return seen
        if (await connection.getBlockHeight('confirmed') > lastValidBlockHeight) {
          const { value: [late] } = await connection.getSignatureStatuses([sig], { searchTransactionHistory: true })
          return late?.confirmationStatus ? late : null
        }
      } catch {} // A rate limit or dropped request is retried; the intent stays saved.
      await new Promise(resolve => setTimeout(resolve, delay))
    }
  }

  async function draw() {
    if ((await connection.getGenesisHash()) !== config.genesisHash) throw new Error('RPCのクラスタが一致しません。')
    if (!wallet.accounts.some(a => a.address === account.address && a.chains.includes(chain)))
      throw new Error('ウォレットのアカウントが変わりました。ページを再読み込みしてください。')
    // A previous attempt of the same intent may have landed after all: check before asking for a new signature.
    if (store.intent && await settle(store.intent, { quiet: true })) return
    if (!view || view.soldOut) return
    result = null
    const intent = ensureIntent(store, bytes => crypto.getRandomValues(bytes))
    // Without a saved request ID a reload could not retry this intent, so do not sign one.
    if (!remember()) throw new Error('この抽選の番号をブラウザに保存できませんでした。プライベートブラウズやストレージの設定を確認してください。')
    const payer = new PublicKey(account.address)
    const requestId = fromHex(intent.requestId)
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed')
    const tx = new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight }).add(await drawInstruction(connection, payer, requestId))
    busy = 'ウォレットで取引を確認してください…'
    render()
    const [signed] = await wallet.features['solana:signTransaction'].signTransaction({
      account, chain, transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }),
    })
    const back = Transaction.from(signed.signedTransaction)
    if (!back.serializeMessage().equals(tx.serializeMessage()) || !back.verifySignatures())
      throw new Error('ウォレットの署名内容を確認できません。')
    // Saved before sending, together with the request ID it carries.
    Object.assign(intent, { sig: bs58.encode(back.signature), lastValidBlockHeight })
    remember()
    busy = '抽選中…チェーンの確認を待っています。'
    render()
    try {
      await connection.sendRawTransaction(signed.signedTransaction, { preflightCommitment: 'confirmed' })
    } catch (error) {
      if (error instanceof SendTransactionError) {
        // A preflight rejection was never forwarded, so this signature cannot land; the request ID stays for a retry.
        delete intent.sig
        remember()
        const kind = classifyNftError(error)
        if (kind === 'alreadyDrawn' || kind === 'soldout') { await settle(intent); return }
        if (kind) throw error
        await settle(intent)
        return
      }
      // After a network error the signature may still land; keep waiting on it.
    }
    const seen = await waitFor(intent)
    if (!seen) {
      if (!(await settle(intent, { quiet: true }))) notice = { kind: 'expired', tone: 'warn', text: nftMessages.expired }
      return
    }
    if (seen.err && isSoldOutStatus(seen.err)) { await settle(intent); return }
    await settle(intent)
  }

  if (registry) {
    registry.on('register', () => { if (!busy && !account) render() })
    registry.on('unregister', () => { if (!busy && !account) render() })
  }
  render()
  refresh()
  return { refresh }
}
