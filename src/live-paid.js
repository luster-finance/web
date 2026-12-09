import { getWallets } from '@wallet-standard/app'
import { Buffer } from 'buffer'
import { clusters, explorer } from './catalog.js'
import { classifyNftError, ensureIntent, fromHex } from './nft.js'
import { decodeQuote, formatUnits } from './pay/quote.js'

globalThis.Buffer ??= Buffer
const [{ Connection, PublicKey, SendTransactionError, Transaction }, bs58, paid] = await Promise.all([
  import('@solana/web3.js'), import('bs58').then(m => m.default), import('./contracts/paid-draw.mjs'),
])

const FEE_RESERVE = 0.01e9 // lamports kept aside for fees and the receipt/NFT accounts
const faucets = { sol: 'https://faucet.solana.com/', usdc: 'https://faucet.circle.com/' }
const supported = (wallet, chain) => wallet.chains.includes(chain) && wallet.features['standard:connect'] && wallet.features['solana:signTransaction']
const short = value => value.slice(0, 4) + '…' + value.slice(-4)
const yen = value => '¥' + (value >= 100 ? Math.round(value).toLocaleString('ja-JP') : value >= 1 ? value.toFixed(2) : value.toPrecision(3))
const usd = value => '$' + (value >= 1e9 ? (value / 1e9).toFixed(1) + 'B' : value >= 1e6 ? (value / 1e6).toFixed(1) + 'M' : value >= 1e3 ? (value / 1e3).toFixed(1) + 'K' : Math.round(value))
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0))
const utm = '?utm_source=luster&utm_medium=referral'

function h(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children.flat().filter(child => child != null && child !== false))
  return node
}
const ext = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer', className: 'ext' }, text, h('span', { ariaHidden: 'true' }, ' ↗'))

async function api(path, body) {
  const response = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(new Error(data.error ?? `見積りサーバーに接続できませんでした（HTTP ${response.status}）。`), { code: data.code })
  return data
}

// The paid ticket: priced in yen, paid in a Solana token at a CoinGecko-based quote the server signs.
export function mountLivePaid(cluster, slots) {
  const config = clusters[cluster]
  const chain = 'solana:' + cluster
  const connection = new Connection(config.rpc, { commitment: 'confirmed', disableRetryOnRateLimit: true })
  const registry = getWallets()
  let setup = null, setupError = null, tokenId = 'sol', offer = null, offerError = null, loadingOffer = false
  let wallet, account, store, key, balance = null, busy = false, notice = null, result = null, timer = null

  const token = () => setup?.tokens.find(t => t.id === tokenId)
  const remember = () => { try { localStorage.setItem(key, JSON.stringify(store)) } catch {} }
  const recall = () => { try { return JSON.parse(localStorage.getItem(key)) } catch { return null } }
  const programReady = () => !!(setup?.programId && setup?.recipient && setup?.signer)

  async function load() {
    try { setup = await api('/api/pay/config'); setupError = null } catch (error) { setupError = error.message }
    render()
    if (setup) requote()
  }

  // Quotes without a wallet show the price and liquidity; with one, the server also signs.
  async function requote() {
    loadingOffer = true
    offerError = null
    render()
    const asked = tokenId
    try {
      const body = { token: asked, cluster }
      if (account && store?.intent && store.intent.token === asked) Object.assign(body, { buyer: account.address, requestId: store.intent.requestId })
      const next = await api('/api/pay/quote', body)
      if (asked !== tokenId) return
      offer = next
    } catch (error) {
      if (asked !== tokenId) return
      offer = null
      offerError = error.message
    } finally {
      if (asked === tokenId) loadingOffer = false
      render()
    }
    clearTimeout(timer)
    timer = setTimeout(() => { if (!busy) requote() }, 60_000)
  }

  async function loadBalance() {
    balance = null
    const t = token()
    if (!account || !t?.devnet) return render()
    try {
      const owner = new PublicKey(account.address)
      if (t.devnet.native) balance = BigInt(await connection.getBalance(owner))
      else {
        const ata = paid.associatedTokenAddress(owner, new PublicKey(t.devnet.mint), new PublicKey(t.devnet.tokenProgram))
        const info = await connection.getTokenAccountBalance(ata).catch(() => null)
        balance = BigInt(info?.value?.amount ?? 0)
      }
    } catch { balance = 'error' }
    render()
  }

  function render() {
    if (slots.machine) renderMachine()
    if (slots.mine) renderMine()
  }

  function picker() {
    return h('fieldset', { className: 'tokens' }, h('legend', {}, '払うトークン'),
      setup.tokens.map(t => h('label', { className: 'token' + (t.id === tokenId ? ' on' : '') },
        h('input', { type: 'radio', name: 'token', value: t.id, checked: t.id === tokenId, disabled: !!busy, onchange: () => choose(t.id) }),
        h('b', {}, t.symbol), h('small', {}, t.devnet ? t.name : '見積りだけ'))))
  }

  function choose(id) {
    if (busy || id === tokenId) return
    tokenId = id
    offer = null
    notice = null
    render()
    requote()
    loadBalance()
  }

  function quoteCard() {
    if (offerError) return h('div', { className: 'quote', role: 'alert' }, h('p', { className: 'warn' }, offerError),
      h('button', { type: 'button', className: 'ghost', onclick: requote }, 'もう一度見積る'))
    if (!offer) return h('div', { className: 'quote' }, h('p', { className: 'muted' }, 'CoinGecko から値段と流動性を取得しています…'))
    const d = offer.display
    const verdict = d.liquidity
    const verdictBox = h('div', { className: 'verdict' },
      h('p', { className: 'verdict-title' }, verdict.title),
      h('ul', {}, verdict.reasons.map(text => h('li', {}, text))))
    verdictBox.dataset.level = verdict.level
    return h('section', { className: 'quote' + (loadingOffer ? ' stale' : ''), ariaLabel: '見積り' },
      d.source === 'mock' ? h('p', { className: 'mock' }, 'モック価格です（CoinGecko の実データではありません）。') : '',
      h('p', { className: 'eyebrow' }, `¥${d.ticketJpy.toLocaleString('ja-JP')} の券 1枚`),
      h('p', { className: 'pay-amount' }, h('b', {}, d.amountText), ' ', d.token.symbol),
      h('dl', { className: 'facts' },
        h('div', {}, h('dt', {}, '1 ' + d.token.symbol), h('dd', {}, yen(d.priceJpy), h('small', {}, ' 取引所全体の値段'))),
        h('div', {}, h('dt', {}, 'Solana 上'), h('dd', {}, yen(d.onchainPriceJpy), h('small', {}, ` 差 ${(d.divergence * 100).toFixed(1)}%`))),
        h('div', {}, h('dt', {}, '24時間'), h('dd', {}, `${d.change24h >= 0 ? '+' : ''}${d.change24h.toFixed(1)}%`))),
      verdictBox,
      d.pools.length ? h('details', { className: 'pools' }, h('summary', {}, `主な取引の場（上位${d.pools.length}つ）`),
        h('ul', {}, d.pools.map(p => h('li', {}, h('span', {}, `${p.name}`), h('small', {}, p.dex), h('b', {}, usd(p.reserveUsd)))))) : '',
      h('p', { className: 'attribution' }, 'Price data by ', ext('https://www.coingecko.com' + utm, 'CoinGecko'),
        ' · On-chain data provided by ', ext('https://www.geckoterminal.com' + utm, 'GeckoTerminal')),
      offer.quote ? h('p', { className: 'muted expiry' }, `この見積りは ${new Date(offer.quote.expiresAt * 1000).toLocaleTimeString('ja-JP')} まで有効です。`) : '')
  }

  function controls() {
    const box = h('div', { className: 'controls' })
    const t = token()
    if (!t || !offer) return box
    if (!t.devnet) return box.append(h('p', { className: 'hint' }, `${t.symbol} は Devnet にないため、このデモでは見積りだけです。払うには SOL か USDC を選んでください。`)), box
    if (offer.display.liquidity.level === 'stop') return box.append(h('p', { className: 'hint' }, '流動性の確認を通らなかったため、このトークンでは払えません。')), box
    if (!programReady()) return box.append(h('p', { className: 'hint' }, '有料抽選のプログラムがまだ Devnet に配置されていないため、今は見積りだけです。')), box
    if (!account) {
      const wallets = registry.get().filter(w => supported(w, chain))
      if (!wallets.length) return box.append(h('p', { className: 'hint' }, `払うには ${config.label} に対応したウォレット（Phantom・Solflare・Backpack など）をこのブラウザで開いてください。`)), box
      const select = h('select', { ariaLabel: '使用するウォレット' }, wallets.map((w, i) => new Option(w.name, String(i))))
      if (wallets.length > 1) box.append(select)
      box.append(action('ウォレットを接続', () => connect(wallets[Number(select.value)])))
      return box
    }
    const amount = BigInt(offer.quote?.amount ?? offer.display.amount)
    const lacking = typeof balance === 'bigint' && balance < amount + (t.devnet.native ? BigInt(FEE_RESERVE) : 0n)
    if (lacking) box.append(h('p', { className: 'hint' }, `${t.symbol} が足りません（手持ち ${formatUnits(balance, t.decimals)} ${t.symbol}）。`, ext(faucets[t.id], `Devnet の ${t.symbol} を受け取る`)))
    const label = store.intent?.sig ? '同じ抽選を再試行' : `${offer.display.amountText} ${t.symbol} で1回引く`
    box.append(action(label, pay, 'primary', lacking))
    if (store.intent?.sig) box.append(ext(explorer(cluster, 'tx', store.intent.sig), '送信した取引を見る'))
    return box
  }

  function renderMachine() {
    if (setupError) return slots.machine.replaceChildren(h('p', { className: 'warn' }, setupError), h('button', { type: 'button', className: 'ghost', onclick: load }, '再読み込み'))
    if (!setup) return slots.machine.replaceChildren(h('p', { className: 'muted' }, '読み込み中…'))
    const problems = setup.problems.length ? h('div', { className: 'setup-problems', role: 'alert' },
      h('p', {}, 'サーバーの設定が足りません:'), h('ul', {}, setup.problems.map(text => h('li', {}, text)))) : ''
    const status = h('p', { className: 'wallet-status', role: 'status' }, busy ? busy : notice?.text ?? (account ? '接続中 ' + short(account.address) : ''))
    if (notice?.tone) status.dataset.tone = notice.tone
    slots.machine.replaceChildren(problems, picker(), quoteCard(), controls(), status, result ? resultCard(result) : '')
  }

  function resultCard(item) {
    return h('section', { className: 'result paid', ariaLabel: '抽選結果' },
      h('div', {},
        h('p', { className: 'eyebrow' }, 'PAID TICKET · PAID'),
        h('h3', {}, `${item.amountText} ${item.symbol} で1回引きました`),
        h('p', {}, '支払いと抽選が1つの取引で確定しました。当選したコインは NFT としてこのウォレットに届きます。'),
        h('dl', { className: 'facts' },
          h('div', {}, h('dt', {}, '支払い'), h('dd', {}, `${item.amountText} ${item.symbol}（¥${item.ticketJpy.toLocaleString('ja-JP')} 相当）`)),
          h('div', {}, h('dt', {}, '受領記録'), h('dd', {}, ext(explorer(cluster, 'address', item.receipt), short(item.receipt))))),
        ext(explorer(cluster, 'tx', item.sig), 'Explorerで支払いと抽選の取引を見る')))
  }

  function renderMine() {
    const list = Object.values(store?.draws ?? {})
    if (!account) return slots.mine.replaceChildren(h('p', { className: 'muted' }, 'ウォレットを接続すると、この券で引いた記録を表示します。'))
    slots.mine.replaceChildren(list.length
      ? h('ol', { className: 'draws' }, list.map(item => h('li', {}, h('span', { className: 'what' }, h('b', {}, `${item.amountText} ${item.symbol}`), h('small', {}, new Date(item.at).toLocaleString('ja-JP'))), ext(explorer(cluster, 'tx', item.sig), '取引'))))
      : h('p', { className: 'muted' }, 'まだ有料の券で引いていません。'))
  }

  function action(label, run, cls = '', disabled = false) {
    return h('button', { type: 'button', className: cls, disabled: !!busy || disabled, onclick: async () => {
      if (busy) return
      notice = null
      busy = label === 'ウォレットを接続' ? '接続中…' : '処理中…'
      render()
      try { await run() }
      catch (error) {
        const kind = classifyNftError(error)
        const text = kind === 'rejected' ? 'ウォレットで署名がキャンセルされました。支払いは行われていません。'
          : kind === 'noFunds' ? '残高が足りないため、支払いと抽選は行われませんでした。'
          : '処理を完了できませんでした。' + (error?.message ? `（${error.message}）` : '')
        notice = { tone: 'warn', text }
      } finally { busy = false; render() }
    } }, label)
  }

  async function connect(choice) {
    const { accounts } = await choice.features['standard:connect'].connect()
    const candidate = accounts.find(a => a.chains.includes(chain) && a.features.includes('solana:signTransaction'))
    if (!candidate) throw new Error(config.label + ' のアカウントを選択してください。')
    wallet = choice
    account = candidate
    key = ['luster-paid-ticket', cluster, setup.programId, candidate.address].join(':')
    store = recall() ?? { draws: {} }
    store.draws ??= {}
    if (store.intent?.token) tokenId = store.intent.token
    loadBalance()
    requote()
  }

  // Everything the wallet will be asked to sign is checked against what the page showed and the server config.
  function checkQuote(signed, t) {
    const fields = decodeQuote(fromB64(signed.quote.bytes))
    const problems = []
    if (fields.buyer !== account.address) problems.push('buyer')
    if (fields.programId !== setup.programId) problems.push('program')
    if (fields.recipient !== setup.recipient) problems.push('recipient')
    if (signed.quote.signer !== setup.signer) problems.push('signer')
    if (fields.mint !== t.devnet.mint) problems.push('mint')
    if (fields.amount.toString() !== signed.display.amount) problems.push('amount')
    if (Buffer.from(fields.requestId).toString('hex') !== store.intent.requestId) problems.push('request ID')
    if (fields.expiresAt * 1000 < Date.now() + 15_000) problems.push('expiry')
    if (problems.length) throw new Error('見積りの内容を確認できません: ' + problems.join(', '))
    return fields
  }

  async function waitFor({ sig, lastValidBlockHeight }) {
    for (let delay = 1000; ; delay = Math.min(delay * 1.5, 5000)) {
      try {
        const { value: [seen] } = await connection.getSignatureStatuses([sig])
        if (seen?.err || ['confirmed', 'finalized'].includes(seen?.confirmationStatus)) return seen
        if (await connection.getBlockHeight('confirmed') > lastValidBlockHeight) {
          const { value: [late] } = await connection.getSignatureStatuses([sig], { searchTransactionHistory: true })
          return late?.confirmationStatus ? late : null
        }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, delay))
    }
  }

  // A paid receipt for this request ID means the payment and the draw both landed.
  async function settle(intent) {
    const receipt = paid.paidReceiptAddress(new PublicKey(setup.programId), new PublicKey(account.address), fromHex(intent.requestId))
    if (!(await connection.getAccountInfo(receipt))) return false
    result = { sig: intent.sig, receipt: receipt.toBase58(), amountText: intent.amountText, symbol: intent.symbol, ticketJpy: intent.ticketJpy }
    store.draws[intent.requestId] = { ...result, at: Date.now() }
    delete store.intent
    remember()
    notice = { tone: 'ok', text: '支払いと抽選を確認しました。' }
    loadBalance()
    return true
  }

  async function pay() {
    if ((await connection.getGenesisHash()) !== config.genesisHash) throw new Error('RPCのクラスタが一致しません。')
    if (!wallet.accounts.some(a => a.address === account.address && a.chains.includes(chain)))
      throw new Error('ウォレットのアカウントが変わりました。ページを再読み込みしてください。')
    if (store.intent?.sig && await settle(store.intent)) return
    const t = token()
    if (store.intent && store.intent.token !== t.id) delete store.intent
    result = null
    const intent = ensureIntent(store, bytes => crypto.getRandomValues(bytes))
    intent.token = t.id
    remember()
    busy = 'CoinGecko の最新の値段で見積りを作っています…'
    render()
    const signed = await api('/api/pay/quote', { token: t.id, cluster, buyer: account.address, requestId: intent.requestId })
    if (!signed.payable) { offer = signed; throw new Error('このトークンでは今は払えません。') }
    offer = signed
    const fields = checkQuote(signed, t)
    const buyer = new PublicKey(account.address)
    const quoteBytes = fromB64(signed.quote.bytes)
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed')
    const tx = new Transaction({ feePayer: buyer, blockhash, lastValidBlockHeight }).add(
      paid.quoteVerifyInstruction({ signer: signed.quote.signer, quoteBytes, signature: fromB64(signed.quote.signature) }),
      paid.drawPaidInstruction({ programId: fields.programId, buyer, requestId: fields.requestId, quoteBytes, quote: signed.quote }))
    busy = `ウォレットで ${signed.display.amountText} ${t.symbol} の支払いを確認してください…`
    render()
    const [out] = await wallet.features['solana:signTransaction'].signTransaction({
      account, chain, transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }),
    })
    const back = Transaction.from(out.signedTransaction)
    if (!back.serializeMessage().equals(tx.serializeMessage()) || !back.verifySignatures())
      throw new Error('ウォレットの署名内容を確認できません。')
    Object.assign(intent, { sig: bs58.encode(back.signature), lastValidBlockHeight, amountText: signed.display.amountText, symbol: t.symbol, ticketJpy: signed.display.ticketJpy })
    remember()
    busy = '支払いと抽選の確定を待っています…'
    render()
    try {
      await connection.sendRawTransaction(out.signedTransaction, { preflightCommitment: 'confirmed' })
    } catch (error) {
      if (error instanceof SendTransactionError) {
        if (await settle(intent)) return
        delete intent.sig
        remember()
        throw error
      }
    }
    const seen = await waitFor(intent)
    if (await settle(intent)) return
    delete intent.sig
    remember()
    notice = { tone: 'warn', text: seen?.err ? '取引が失敗しました。支払いは行われていません。もう一度お試しください。' : '取引の有効期限が切れました。支払いは行われていません。もう一度お試しください。' }
  }

  registry.on('register', () => { if (!busy && !account) render() })
  registry.on('unregister', () => { if (!busy && !account) render() })
  render()
  load()
  return { requote }
}
