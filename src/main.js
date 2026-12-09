import { clusters, coins, serialOf } from './catalog.js'
import './style.css'

const url = new URL(location.href)
// Devnet is the default for sales demos; ?cluster=testnet stays available and shows its own state.
const cluster = url.searchParams.get('cluster') === 'testnet' ? 'testnet' : 'devnet'
const network = clusters[cluster]
const suffix = cluster === 'testnet' ? '?cluster=testnet' : ''
const href = path => path + suffix
const path = url.pathname.replace(/\/$/, '') || '/'
const isShop = path === '/' || path === '/shop'
const isDemo = path === '/demo'
const coin = coins.find(item => path === '/shop/' + item.id)
const link = (path, name, cls = '') => `<a class="${cls}" href="${href(path)}">${name}</a>`
const arrow = '<span aria-hidden="true">↗</span>'
const coinArt = item => `<div class="art ${item.theme}"><img src="/images/stream-${item.id}.webp" alt="${item.motif}の架空コイン" width="512" height="512"></div>`

const about = `<aside class="method"><div><p class="eyebrow">ABOUT THIS DEMO</p><h2>引いたら、丸ごと1枚。</h2></div><div><p>架空コイン32枚の在庫から、1回につき1枚をまるごと抽選してウォレットに割り当てます。同じコインが二人に当たることはなく、在庫がなくなれば完売です。代金はかからず、必要なのはテストSOLのネットワーク手数料だけです。</p>${link('/demo', '抽選記録を見る →', 'text-link')}</div></aside>`

function gacha() {
  return `<section class="intro"><div><p class="eyebrow">FREE COIN GACHA</p><h1>無料コインガチャ<span class="dot">.</span></h1><p>架空コインの在庫から、1回につき丸ごと1枚を引けます。</p></div>
    ${link('/demo', '抽選記録 ' + arrow, 'text-link')}</section>
    <div class="stage"><section class="machine" aria-labelledby="machine-title"><h2 id="machine-title">1回引く</h2><div id="machine"></div></section>
    <section class="mine" aria-labelledby="mine-title"><h2 id="mine-title">獲得履歴</h2><div id="mine"></div></section></div>
    <section aria-labelledby="lineup-title"><div class="section-head"><h2 id="lineup-title">封入候補</h2><p>3種類の図案、合計32枚。引かれたコインは在庫から外れます。</p></div><div id="lineup" class="catalogue"></div></section>
    ${about}`
}

function detail(item) {
  return `${link('/shop', '← ガチャに戻る', 'back')}<article class="detail"><div class="plate"><span class="specimen">SPECIMEN / ${item.number}</span>${coinArt(item)}</div>
  <div class="details"><p class="eyebrow">${item.english.toUpperCase()}</p><h1>${item.name}</h1><p>${item.description}</p>
  <dl><div><dt>シリアル</dt><dd>${serialOf(item.first)} – ${serialOf(item.last)}</dd></div><div><dt>図案</dt><dd>${item.motif}</dd></div><div><dt>種別</dt><dd>架空のコイン見本（実物の配送なし）</dd></div><div><dt>残数</dt><dd id="coin-left" data-coin="${item.id}">読み込み中…</dd></div></dl>
  ${link('/shop', '無料ガチャで引く →', 'cta')}</div></article>`
}

function records() {
  return `${link('/shop', '← ガチャに戻る', 'back')}<section class="intro"><div><p class="eyebrow">DRAW RECORD</p><h1>抽選記録<span class="dot">.</span></h1><p>${network.label} 上の在庫アカウントに記録された、すべての抽選結果と取引です。</p></div></section>
  <section class="receipt" aria-label="抽選記録"><div id="ledger"></div></section>${about}`
}

const title = isShop ? '無料コインガチャ' : isDemo ? '抽選記録' : coin?.name ?? 'ページが見つかりません'
document.title = title + ' | Luster'
document.getElementById('app').innerHTML = `<header><div class="bar">
${link('/', '<img src="/images/luster.svg" alt="Luster" width="130" height="24">', 'brand')}
<nav aria-label="主要メニュー">${link('/shop', 'ガチャ', isShop || coin ? 'active' : '')}${link('/demo', '抽選記録', isDemo ? 'active' : '')}</nav>
<span class="network"><i></i>${network.label}</span></div></header>
<main id="content">${isShop ? gacha() : isDemo ? records() : coin ? detail(coin) : `<h1>${title}</h1>${link('/shop', 'ガチャに戻る')}`}</main>
<footer><div class="footer-in"><div><b>Luster</b><p>架空のコインを使った無料のテスト環境です。代金の受け取り、現物の保管・配送、買い戻しは行いません。</p></div>
<div class="cluster-links" aria-label="接続先"><span>接続先</span><a href="${path}" ${cluster==='devnet'?'aria-current="true"':''}>Devnet</a><a href="${path}?cluster=testnet" ${cluster==='testnet'?'aria-current="true"':''}>Testnet</a></div></div></footer>`

const slot = id => document.getElementById(id)
if (isShop || isDemo || coin) {
  const slots = { href, machine: slot('machine'), mine: slot('mine'), lineup: slot('lineup'), ledger: slot('ledger'), coin: slot('coin-left') }
  if (slots.machine) slots.machine.textContent = '読み込み中…'
  import('./live.js').then(({ mountLive }) => mountLive(cluster, slots)).catch(() => {
    const target = slots.machine ?? slots.ledger ?? slots.coin
    target.textContent = 'ガチャ機能を読み込めませんでした。ページを再読み込みしてください。'
  })
}
