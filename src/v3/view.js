// Views shared by the Edition V3 pages. Everything shown comes from the index: on-chain state plus the
// metadata JSON the asset URI points at. Missing data is said to be missing, never filled in.
import { freshness } from './api.js'
import { ago, explorer, ext, h, number, pad2, short } from '../ui.js'

export const trait = (metadata, name) => metadata?.attributes?.find(a => a.trait_type === name)?.value

export function holder(item, pool, me) {
  if (!item.minted) return { text: 'Not minted', tone: 'warn' }
  if (item.inEscrow) return { text: 'In escrow · available', tone: 'ok' }
  if (me && item.owner === me) return { text: 'Owned by you', tone: 'mine' }
  return { text: 'Drawn · held by ' + short(item.owner), tone: '' }
}

export function coinImage(item, size = 'card') {
  const src = item.metadata?.image
  if (!src) return h('div', { className: 'coin-img missing ' + size, role: 'img', ariaLabel: 'Image not loaded yet' }, h('span', {}, item.metadataError ? 'Metadata unavailable' : 'Metadata loading'))
  return h('div', { className: 'coin-img ' + size }, h('img', { src, alt: `${item.metadata.name}, illustrative photo of a fictional coin`, loading: 'lazy', width: 320, height: 320 }))
}

export function coinCard(item, me) {
  const state = holder(item, null, me)
  const name = item.metadata?.name ?? item.name ?? `Serial ${pad2(item.serial)}`
  return h('a', { className: 'coin-card', href: `/coins/${pad2(item.serial)}` },
    coinImage(item),
    h('div', { className: 'coin-meta' },
      h('p', { className: 'label-md' }, `#${pad2(item.serial)} · ${[trait(item.metadata, 'Metal'), trait(item.metadata, 'Denomination')].filter(Boolean).join(' ') || 'Metadata pending'}`),
      h('h3', {}, name),
      h('p', { className: 'chip-status ' + state.tone }, state.text)))
}

export function freshnessBar(index, onRefresh) {
  const f = freshness(index)
  return h('p', { className: 'freshness ' + f.tone, role: 'status' },
    h('span', { className: 'pulse', ariaHidden: 'true' }), f.text,
    onRefresh ? h('button', { type: 'button', className: 'link-button', onclick: onRefresh }, 'Refresh') : '')
}

export function countsRow(counts, pool) {
  const cell = (label, value, note) => h('div', { className: 'stat' }, h('p', { className: 'label-md' }, label), h('p', { className: 'stat-value' }, value), note ? h('p', { className: 'stat-note' }, note) : '')
  return h('div', { className: 'stats' },
    cell('IN ESCROW', number(counts.inEscrow), `of ${counts.size} pre-minted`),
    cell('DRAWN', number(counts.claimed), 'transferred to winners'),
    cell('IN QUEUE', pool ? number(pool.pending) : '—', 'waiting for randomness'),
    cell('MINTED', `${number(counts.minted)}/${counts.size}`, 'Metaplex Core assets'))
}

export const addressLink = (address, label) => ext(explorer('address', address), label ?? short(address))
export const txLink = (sig, label) => ext(explorer('tx', sig), label ?? short(sig))

export function errorBox(error, retry) {
  return h('div', { className: 'notice error', role: 'alert' }, h('p', {}, error.message ?? String(error)),
    retry ? h('button', { type: 'button', className: 'btn-secondary small', onclick: retry }, 'Try again') : '')
}

export const loading = text => h('p', { className: 'loading', role: 'status' }, h('span', { className: 'spinner', ariaHidden: 'true' }), text)
export { ago }
