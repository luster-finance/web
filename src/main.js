import { clusters, coins, serialOf } from './catalog.js'
import './style.css'

const url = new URL(location.href)
// Devnet is the default for sales demos; ?cluster=testnet stays available and shows its own state.
const cluster = url.searchParams.get('cluster') === 'testnet' ? 'testnet' : 'devnet'
const network = clusters[cluster]
// Demo V2 is the sales default since it went live on Devnet (contracts client/nft-devnet.json);
// ?series=v1 keeps the earlier whole-coin assignment demo. The two keep separate inventories and histories.
const DEFAULT_SERIES = 'v2'
const series = ['v1', 'v2'].includes(url.searchParams.get('series')) ? url.searchParams.get('series') : DEFAULT_SERIES
const isV2 = series === 'v2'
const query = (c, s) => {
  const params = new URLSearchParams()
  if (c === 'testnet') params.set('cluster', 'testnet')
  if (s !== DEFAULT_SERIES) params.set('series', s)
  return params.size ? '?' + params : ''
}
const suffix = query(cluster, series)
const href = path => path + suffix
const seriesLabel = isV2 ? 'Demo V2 NFT' : DEFAULT_SERIES === 'v1' ? '' : '旧ガチャ V1'
const path = url.pathname.replace(/\/$/, '') || '/'
const isShop = path === '/' || path === '/shop'
const isDemo = path === '/demo'
const isPay = path === '/pay'
const coin = coins.find(item => path === '/shop/' + item.id)
const link = (path, name, cls = '') => `<a class="${cls}" href="${href(path)}">${name}</a>`
const arrow = '<span aria-hidden="true">↗</span>'
const coinArt = item => `<div class="art ${item.theme}"><img src="/images/stream-${item.id}.webp" alt="${item.motif}の架空コイン" width="512" height="512"></div>`

const aboutV2 = `<aside class="method"><div><p class="eyebrow">ABOUT DEMO V2</p><h2>引いたら、NFTを1枚。</h2></div><div><p>Demo V2 は、架空コイン32枚の在庫から1回につき1枚を抽選し、Metaplex Core の NFT としてウォレットに発行します。抽選ごとにブラウザで作る番号（request ID）で受領記録を作るため、同じ抽選を再試行しても二重には発行されません。代金はかからず、必要なのはテストSOLの手数料と NFT アカウントの作成費だけです。これまでのガチャ（V1）とは在庫も獲得履歴も別です。</p>${link('/demo', '発行記録を見る →', 'text-link')}</div></aside>`
const about = isV2 ? aboutV2 : `<aside class="method"><div><p class="eyebrow">ABOUT THIS DEMO</p><h2>引いたら、丸ごと1枚。</h2></div><div><p>架空コイン32枚の在庫から、1回につき1枚をまるごと抽選してウォレットに割り当てます。同じコインが二人に当たることはなく、在庫がなくなれば完売です。代金はかからず、必要なのはテストSOLのネットワーク手数料だけです。</p>${link('/demo', '抽選記録を見る →', 'text-link')}</div></aside>`

function gacha() {
  const lead = isV2 ? '架空コインの Demo V2 在庫から、1回につき1枚を NFT として受け取れます。' : '架空コインの在庫から、1回につき丸ごと1枚を引けます。'
  return `<section class="intro"><div><p class="eyebrow">FREE COIN GACHA${isV2 ? ' · DEMO V2' : ''}</p><h1>無料コインガチャ<span class="dot">.</span></h1><p>${lead}</p></div>
    ${link('/demo', '抽選記録 ' + arrow, 'text-link')}</section>
    <div class="stage"><section class="machine" aria-labelledby="machine-title"><h2 id="machine-title">1回引く</h2><div id="machine"></div></section>
    <section class="mine" aria-labelledby="mine-title"><h2 id="mine-title">${isV2 ? '獲得履歴（Demo V2）' : '獲得履歴'}</h2><div id="mine"></div></section></div>
    <section aria-labelledby="lineup-title"><div class="section-head"><h2 id="lineup-title">封入候補</h2><p>3種類の図案、合計32枚。引かれたコインは在庫から外れます。</p></div><div id="lineup" class="catalogue"></div></section>
    ${about}`
}

function detail(item) {
  return `${link('/shop', '← ガチャに戻る', 'back')}<article class="detail"><div class="plate"><span class="specimen">SPECIMEN / ${item.number}</span>${coinArt(item)}</div>
  <div class="details"><p class="eyebrow">${item.english.toUpperCase()}</p><h1>${item.name}</h1><p>${item.description}</p>
  <dl><div><dt>シリアル</dt><dd>${serialOf(item.first)} – ${serialOf(item.last)}</dd></div><div><dt>図案</dt><dd>${item.motif}</dd></div><div><dt>種別</dt><dd>架空のコイン見本（実物の配送なし）</dd></div><div><dt>残数</dt><dd id="coin-left" data-coin="${item.id}">読み込み中…</dd></div></dl>
  ${link('/shop', '無料ガチャで引く →', 'cta')}</div></article>`
}

// The paid ticket lives on its own page and keeps the free gacha above unchanged.
function payPage() {
  return `<section class="intro"><div><p class="eyebrow">PAID TICKET · PAY WITH ANY SOLANA TOKEN</p><h1>円で買う、ガチャ券<span class="dot">.</span></h1><p>1回の値段は円で決まっています。手持ちの Solana トークンを選ぶと、CoinGecko の最新の値段から払う量を計算し、そのトークンで払って大丈夫かを確かめてから引けます。</p></div>
    ${link('/shop', '無料ガチャ ' + arrow, 'text-link')}</section>
    <p class="devnet-note">${cluster === 'devnet' ? 'これは Solana Devnet のデモです。実際に払えるのはテスト用の SOL と Devnet USDC で、値段と流動性は Solana メインネットの CoinGecko データを使っています。本物のお金は動きません。' : '有料の券は今のところ Solana Devnet だけで使えます。'}</p>
    <div class="stage"><section class="machine" aria-labelledby="machine-title"><h2 id="machine-title">券を1枚買って引く</h2><div id="machine"></div></section>
    <section class="mine" aria-labelledby="mine-title"><h2 id="mine-title">この券で引いた記録</h2><div id="mine"></div></section></div>
    <aside class="method"><div><p class="eyebrow">HOW IT WORKS</p><h2>値段は円、払うのはトークン。</h2></div><div><p>サーバーが CoinGecko から、取引所全体の円建ての値段と、Solana 上の取引所での値段・取引の場の大きさを取ります。2つの値段が大きく食い違うときや、取引の場が小さすぎるときは、見積りを出しません。見積り（払う量・受取先・あなたのウォレット・有効期限）はサーバーが署名し、支払いと抽選は1つの取引でまとめて確定します。</p></div></aside>`
}

function records() {
  return `${link('/shop', '← ガチャに戻る', 'back')}<section class="intro"><div><p class="eyebrow">DRAW RECORD</p><h1>抽選記録<span class="dot">.</span></h1><p>${isV2 ? `${network.label} 上の Demo V2 で発行された NFT と、その受領記録・現在の所有者です。` : `${network.label} 上の在庫アカウントに記録された、すべての抽選結果と取引です。`}</p></div></section>
  <section class="receipt" aria-label="抽選記録"><div id="ledger"></div></section>${about}`
}

const title = isShop ? '無料コインガチャ' : isDemo ? '抽選記録' : isPay ? '円で買うガチャ券' : coin?.name ?? 'ページが見つかりません'
document.title = title + ' | Luster'
document.getElementById('app').innerHTML = `<header><div class="bar">
${link('/', '<img src="/images/luster.svg" alt="Luster" width="130" height="24">', 'brand')}
<nav aria-label="主要メニュー">${link('/shop', 'ガチャ', isShop || coin ? 'active' : '')}${link('/demo', '抽選記録', isDemo ? 'active' : '')}${link('/pay', '円で買う', isPay ? 'active' : '')}</nav>
<span class="network"><i></i>${network.label}${seriesLabel ? `<small>${seriesLabel}</small>` : ''}</span></div></header>
<main id="content">${isShop ? gacha() : isPay ? payPage() : isDemo ? records() : coin ? detail(coin) : `<h1>${title}</h1>${link('/shop', 'ガチャに戻る')}`}</main>
<footer><div class="footer-in"><div><b>Luster</b><p>架空のコインを使った無料のテスト環境です。代金の受け取り、現物の保管・配送、買い戻しは行いません。</p></div>
<div class="switches"><div class="cluster-links" aria-label="接続先"><span>接続先</span><a href="${path}${query('devnet', series)}" ${cluster==='devnet'?'aria-current="true"':''}>Devnet</a><a href="${path}${query('testnet', series)}" ${cluster==='testnet'?'aria-current="true"':''}>Testnet</a></div>
<div class="cluster-links" aria-label="ガチャの版"><span>版</span><a href="${path}${query(cluster, 'v1')}" ${!isV2?'aria-current="true"':''}>V1 割当</a><a href="${path}${query(cluster, 'v2')}" ${isV2?'aria-current="true"':''}>Demo V2 NFT</a></div></div></div></footer>`

const slot = id => document.getElementById(id)
if (isPay) {
  const slots = { machine: slot('machine'), mine: slot('mine') }
  slots.machine.textContent = '読み込み中…'
  if (cluster !== 'devnet') slots.machine.textContent = '有料の券は Solana Devnet で開いてください。'
  else import('./live-paid.js').then(m => m.mountLivePaid(cluster, slots)).catch(error => {
    console.error(error)
    slots.machine.textContent = '券の機能を読み込めませんでした。ページを再読み込みしてください。'
  })
} else if (isShop || isDemo || coin) {
  const slots = { href, machine: slot('machine'), mine: slot('mine'), lineup: slot('lineup'), ledger: slot('ledger'), coin: slot('coin-left') }
  if (slots.machine) slots.machine.textContent = '読み込み中…'
  const live = isV2 ? import('./live-nft.js').then(m => m.mountLiveNft) : import('./live.js').then(m => m.mountLive)
  live.then(mount => mount(cluster, slots)).catch(() => {
    const target = slots.machine ?? slots.ledger ?? slots.coin
    target.textContent = 'ガチャ機能を読み込めませんでした。ページを再読み込みしてください。'
  })
}
