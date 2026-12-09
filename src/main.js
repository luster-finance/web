import { clusters, coins, serialOf } from './catalog.js'
import { mountPrivy, onSession, signIn, signOut } from './privy.js'
import { h, short } from './ui.js'
import './style.css'

const url = new URL(location.href)
const path = url.pathname.replace(/\/$/, '') || '/'

// Earlier editions keep their own routes: /shop and /demo (V2 NFT by default, ?series=v1 for V1) and /pay.
// ?cluster=testnet is only meaningful there; Edition V3 runs on Devnet.
const cluster = url.searchParams.get('cluster') === 'testnet' ? 'testnet' : 'devnet'
const network = clusters[cluster]
const series = url.searchParams.get('series') === 'v1' ? 'v1' : 'v2'
const legacyQuery = (c, s) => {
  const params = new URLSearchParams()
  if (c === 'testnet') params.set('cluster', 'testnet')
  if (s !== 'v2') params.set('series', s)
  return params.size ? '?' + params : ''
}
const legacyHref = p => p + legacyQuery(cluster, series)

const coinMatch = /^\/coins\/(\d{1,3})$/.exec(path)
const legacyCoin = coins.find(item => path === '/shop/' + item.id)
const routes = {
  '/': { title: 'Draw one of 100 coins', nav: 'home', page: () => import('./pages/home.js') },
  '/coins': { title: 'Gallery', nav: 'coins', page: () => import('./pages/gallery.js') },
  '/draw': { title: 'Draw a coin', nav: 'draw', page: () => import('./pages/draw.js') },
  '/portfolio': { title: 'Portfolio', nav: 'portfolio', page: () => import('./pages/portfolio.js') },
  '/activity': { title: 'Activity', nav: 'activity', page: () => import('./pages/activity.js') },
  '/pay': { title: 'Pay with a Solana token', nav: 'pay', legacy: 'pay' },
  '/shop': { title: series === 'v1' ? 'Edition V1 draw' : 'Edition V2 NFT draw', nav: 'archive', legacy: 'shop' },
  '/demo': { title: series === 'v1' ? 'Edition V1 records' : 'Edition V2 records', nav: 'archive', legacy: 'demo' },
}
const route = coinMatch ? { title: 'Coin #' + coinMatch[1], nav: 'coins', page: () => import('./pages/coin.js'), serial: Number(coinMatch[1]) }
  : legacyCoin ? { title: legacyCoin.english, nav: 'archive', legacy: 'coin' }
  : routes[path] ?? { title: 'Page not found', nav: null }

document.title = route.title + ' · Luster Devnet'
const link = (href, label, key) => h('a', { href, className: route.nav === key ? 'active' : '', ariaCurrent: route.nav === key ? 'page' : null }, label)

const account = h('div', { className: 'account' })
const header = h('header', { className: 'site-header' }, h('div', { className: 'bar' },
  h('a', { href: '/', className: 'brand', ariaLabel: 'Luster home' },
    h('img', { src: '/brand/lockup-ink.svg', alt: 'Luster', width: 116, height: 26, className: 'lockup' }),
    h('img', { src: '/brand/mark-ink.svg', alt: '', width: 28, height: 28, className: 'mark', ariaHidden: 'true' })),
  h('nav', { ariaLabel: 'Main' },
    link('/coins', 'Gallery', 'coins'), link('/draw', 'Draw', 'draw'), link('/portfolio', 'Portfolio', 'portfolio'),
    link('/activity', 'Activity', 'activity'), link('/pay', 'Pay with tokens', 'pay')),
  h('span', { className: 'network', title: 'All transactions use Solana Devnet test tokens' }, h('i', { ariaHidden: 'true' }), route.legacy && cluster === 'testnet' ? 'TESTNET' : 'DEVNET'),
  account))

const main = h('main', { id: 'content', tabIndex: -1 })
const footer = h('footer', {}, h('div', { className: 'footer-in' },
  h('div', {}, h('img', { src: '/brand/lockup-ink.svg', alt: 'Luster', width: 92, height: 21 }),
    h('p', {}, 'A Solana Devnet demo with fictional coins. Test tokens only: no real payment, no physical coins, no value, no buy-back.')),
  h('div', { className: 'switches' },
    h('p', { className: 'eyebrow' }, 'EARLIER EDITIONS'),
    h('div', { className: 'cluster-links' },
      h('a', { href: '/shop' }, 'V2 NFT draw'), h('a', { href: '/shop?series=v1' }, 'V1 whole-coin draw'),
      h('a', { href: '/demo' }, 'V2 records'), h('a', { href: '/shop?cluster=testnet&series=v1' }, 'Testnet')),
    h('p', { className: 'fine' }, '© Luster Finance'))))

document.getElementById('app').replaceChildren(header, main, footer)
addEventListener('scroll', () => header.classList.toggle('scrolled', scrollY > 8), { passive: true })

mountPrivy(clusters.devnet.rpc)
onSession(s => {
  if (!s.ready) return account.replaceChildren(h('span', { className: 'label-status' }, 'LOADING…'))
  if (!s.authenticated) return account.replaceChildren(h('button', { type: 'button', className: 'btn-secondary small', onclick: () => signIn().catch(() => {}) }, 'Sign in'))
  account.replaceChildren(h('details', { className: 'menu' },
    h('summary', { ariaLabel: 'Account menu' }, h('span', { className: 'dot-ok', ariaHidden: 'true' }), s.wallet ? short(s.wallet.address) : 'Signed in'),
    h('div', { className: 'menu-panel' },
      h('p', { className: 'label-status' }, s.user?.method === 'injected' ? 'DIRECT WALLET · NOT PRIVY' : 'SIGNED IN WITH PRIVY'),
      s.user?.email ? h('p', {}, s.user.email) : '',
      s.wallet ? h('p', {}, h('code', {}, s.wallet.address), h('br'), h('small', {}, s.wallet.label + ' · Devnet')) : h('p', {}, 'Creating your Solana wallet…'),
      h('a', { href: '/portfolio' }, 'Portfolio'),
      h('button', { type: 'button', className: 'btn-secondary small', onclick: () => signOut() }, 'Sign out'))))
})

// ---- Earlier editions (V1 whole-coin assignment, V2 NFT mint, V2 paid ticket) ----
const coinArt = item => `<div class="art ${item.theme}"><img src="/images/stream-${item.id}.webp" alt="Illustrative photo of the ${item.english} fictional coin" width="512" height="512"></div>`
const archived = `<p class="devnet-note">Earlier edition, kept for reference. The current edition is <a class="text-link" href="/coins">Edition V3: 100 pre-minted coins</a>.</p>`

function legacyShop() {
  const v2 = series === 'v2'
  return `${archived}<section class="intro"><div><p class="eyebrow">${v2 ? 'EDITION V2 · NFT MINTED ON DRAW' : 'EDITION V1 · WHOLE-COIN ASSIGNMENT'}</p><h1>${v2 ? 'Free NFT draw' : 'Free coin draw'}</h1>
    <p>${v2 ? 'Each draw picks one of 32 fictional coins and mints it as a Metaplex Core NFT to your wallet.' : 'Each draw assigns one whole fictional coin from a stock of 32 to your wallet.'}</p></div>
    <a class="text-link" href="${legacyHref('/demo')}">Draw records <span aria-hidden="true">↗</span></a></section>
    <div class="stage"><section class="machine" aria-labelledby="machine-title"><h2 id="machine-title">Draw once</h2><div id="machine"></div></section>
    <section class="mine" aria-labelledby="mine-title"><h2 id="mine-title">Your draws</h2><div id="mine"></div></section></div>
    <section aria-labelledby="lineup-title"><div class="section-head"><h2 id="lineup-title">Designs in this draw</h2><p>Three designs, 32 coins in total. A drawn coin leaves the stock.</p></div><div id="lineup" class="catalogue"></div></section>`
}
function legacyRecords() {
  return `${archived}<a class="back" href="${legacyHref('/shop')}">← Back to the draw</a><section class="intro"><div><p class="eyebrow">DRAW RECORDS</p><h1>Draw records</h1><p>${series === 'v2' ? `NFTs minted by Edition V2 on ${network.label}, with their receipts and current owners.` : `Every draw and transaction recorded in the Edition V1 inventory account on ${network.label}.`}</p></div></section>
  <section class="receipt" aria-label="Draw records"><div id="ledger"></div></section>`
}
function legacyCoinPage(item) {
  return `${archived}<a class="back" href="${legacyHref('/shop')}">← Back to the draw</a><article class="detail"><div class="plate"><span class="specimen">SPECIMEN / ${item.number}</span>${coinArt(item)}</div>
  <div class="details"><p class="eyebrow">${item.english.toUpperCase()}</p><h1>${item.english}</h1><p>${item.description}</p>
  <dl><div><dt>Serials</dt><dd>${serialOf(item.first)} – ${serialOf(item.last)}</dd></div><div><dt>Motif</dt><dd>${item.motif}</dd></div><div><dt>Type</dt><dd>Fictional coin specimen (nothing is shipped)</dd></div><div><dt>Left</dt><dd id="coin-left" data-coin="${item.id}">Loading…</dd></div></dl>
  <a class="btn-primary" href="${legacyHref('/shop')}">Draw for free</a></div></article>`
}
function legacyPay() {
  return `<section class="intro"><div><p class="eyebrow">PAID TICKET · PAY WITH ANY SOLANA TOKEN</p><h1>A ¥500 ticket, paid in tokens</h1><p>One ticket has a fixed price in Japanese yen. Pick a Solana token you hold: the page turns the live CoinGecko price into the amount to pay and checks that the token is safe to pay with before you draw.</p></div>
    <a class="text-link" href="/draw">Free draw <span aria-hidden="true">↗</span></a></section>
    <p class="devnet-note">${cluster === 'devnet' ? 'This runs on Solana Devnet. You can actually pay with Devnet SOL and Devnet USDC; prices and liquidity come from CoinGecko’s Solana mainnet data. No real money moves.' : 'Paid tickets work on Solana Devnet only.'}</p>
    <div class="stage"><section class="machine" aria-labelledby="machine-title"><h2 id="machine-title">Buy one ticket and draw</h2><div id="machine"></div></section>
    <section class="mine" aria-labelledby="mine-title"><h2 id="mine-title">Draws with this ticket</h2><div id="mine"></div></section></div>
    <aside class="method"><div><p class="eyebrow">HOW IT WORKS</p><h2>Priced in yen, paid in tokens.</h2></div><div><p>The server reads the yen price across exchanges and the price and depth of Solana DEX pools from CoinGecko. If the two prices disagree too much or the pools are too thin, it does not quote. The server signs the quote (amount, recipient, your wallet, expiry), and payment and draw settle together in one transaction.</p></div></aside>`
}

function legacy(kind) {
  main.innerHTML = kind === 'shop' ? legacyShop() : kind === 'demo' ? legacyRecords() : kind === 'pay' ? legacyPay() : legacyCoinPage(legacyCoin)
  const slot = id => document.getElementById(id)
  if (kind === 'pay') {
    const slots = { machine: slot('machine'), mine: slot('mine') }
    slots.machine.textContent = cluster !== 'devnet' ? 'Open paid tickets on Solana Devnet.' : 'Loading…'
    if (cluster === 'devnet') import('./live-paid.js').then(m => m.mountLivePaid(cluster, slots)).catch(error => {
      console.error(error)
      slots.machine.textContent = 'The ticket could not load. Reload the page.'
    })
    return
  }
  const slots = { href: legacyHref, machine: slot('machine'), mine: slot('mine'), lineup: slot('lineup'), ledger: slot('ledger'), coin: slot('coin-left') }
  if (slots.machine) slots.machine.textContent = 'Loading…'
  const live = series === 'v2' ? import('./live-nft.js').then(m => m.mountLiveNft) : import('./live.js').then(m => m.mountLive)
  live.then(mount => mount(cluster, slots)).catch(() => {
    const target = slots.machine ?? slots.ledger ?? slots.coin
    target.textContent = 'The draw could not load. Reload the page.'
  })
}

if (route.legacy) legacy(route.legacy)
else if (route.page) route.page().then(m => m.default(main, { serial: route.serial })).catch(error => {
  console.error(error)
  main.replaceChildren(h('div', { className: 'empty' }, h('h1', {}, 'This page could not load'), h('p', {}, 'Reload the page. If it keeps failing, the site may be updating.')))
})
else main.replaceChildren(h('div', { className: 'empty' }, h('p', { className: 'eyebrow' }, '404'), h('h1', {}, 'Page not found'), h('a', { className: 'btn-primary', href: '/coins' }, 'Open the gallery')))
