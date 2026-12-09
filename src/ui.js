// Small DOM helpers shared by every page.
export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue
    if (key === 'dataset') Object.assign(node.dataset, value)
    else if (key.startsWith('aria') || key === 'role' || key === 'for') node.setAttribute(key === 'for' ? 'for' : key.replace(/^aria([A-Z])/, (_, c) => 'aria-' + c.toLowerCase()), value)
    else if (key in node) node[key] = value
    else node.setAttribute(key, value)
  }
  node.append(...children.flat(Infinity).filter(child => child != null && child !== false))
  return node
}
export const short = value => value ? value.slice(0, 4) + '…' + value.slice(-4) : ''
export const ext = (href, text, cls = 'ext') => h('a', { href, target: '_blank', rel: 'noopener noreferrer', className: cls }, text, h('span', { className: 'sr-only' }, ' (opens in a new tab)'), h('span', { ariaHidden: 'true' }, ' ↗'))
export const explorer = (kind, value, cluster = 'devnet') => `https://explorer.solana.com/${kind}/${encodeURIComponent(value)}?cluster=${cluster}`
export const pad2 = n => String(n).padStart(2, '0')
export const number = n => new Intl.NumberFormat('en-US').format(n)
export function ago(ms) {
  if (ms == null) return 'never'
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s ago`
  const m = Math.round(s / 60)
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`
}
export const when = seconds => seconds ? new Date(seconds * 1000).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : ''
export const status = (label, tone = '') => h('span', { className: 'label-status ' + tone }, label)

// Each call starts a new load and returns `current()`, true only while no newer load has started. Pages check it
// before rendering, so a slow, superseded response (another filter, page or wallet) never overwrites newer state.
export function loads() {
  let generation = 0
  return () => { const id = ++generation; return () => id === generation }
}
// Disables every button inside `root` until the next render replaces them.
export const lock = root => root.querySelectorAll('button').forEach(b => { b.disabled = true })
