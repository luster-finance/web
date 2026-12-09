import { readFileSync, writeFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { Connection, Keypair, PublicKey } from '@solana/web3.js'
import { readDraw } from '../src/contracts/coin-nft.mjs'
import receipt from '../src/contracts/nft-devnet.json' with { type: 'json' }
import { injectWallet } from './wallet.mjs'

// Live Demo V2 check of a deployed site on Devnet: BASE_URL=https://testnet.luster.finance [LIVE_SERIES_QUERY='?series=v2'].
// LIVE_NFT_DRAW=1 LIVE_KEYPAIR=<test-only key json> mints one NFT from the shared inventory (desktop project only).
test.skip(!process.env.BASE_URL, 'set BASE_URL to run the live suite')
const q = process.env.LIVE_SERIES_QUERY ?? ''
const shot = (page, name) => page.screenshot({ path: `shots/live-v2-${test.info().project.name}-${name}.png`, fullPage: true })
const hex = s => Uint8Array.from(s.match(/../g), b => parseInt(b, 16))
const connection = new Connection('https://api.devnet.solana.com', 'confirmed')

test('the Devnet receipt from contracts reads back through readDraw', async ({}, info) => {
  test.skip(info.project.name !== 'desktop-chromium')
  const drawn = await readDraw(connection, new PublicKey(receipt.recipient), hex(receipt.requestId))
  expect({ serial: drawn.serial, asset: drawn.asset, recipient: drawn.recipient, receipt: drawn.receipt, name: drawn.name })
    .toEqual({ serial: receipt.serial, asset: receipt.asset, recipient: receipt.recipient, receipt: receipt.receipt, name: receipt.name })
  writeFileSync('shots/live-v2-receipt06.json', JSON.stringify({ ...drawn, uri: undefined }, null, 2))
})

test('the Demo V2 page reads the Devnet inventory and lists the past issues', async ({ page }) => {
  await page.goto('/shop' + q)
  await expect(page.locator('.network')).toContainText('Devnet')
  await expect(page.locator('.count .eyebrow')).toContainText('DEMO V2')
  await expect(page.locator('.figure')).toContainText(' of 32 left')
  await shot(page, 'home')
  await page.goto('/demo' + q)
  const row = page.locator('#ledger .draws li', { hasText: '#06' })
  await expect(row).toBeVisible({ timeout: 60_000 })
  await expect(page.locator('#ledger .draws li', { hasText: 'Could not verify' })).toHaveCount(0)
  await expect(row.getByRole('link', { name: 'Transaction' })).toHaveAttribute('href', new RegExp(receipt.drawSignature))
  await expect(page.getByRole('link', { name: /Program deployment/ })).toHaveAttribute('href', new RegExp(receipt.deploySignature))
  await shot(page, 'record')
})

test('the V1 demo and its history stay reachable', async ({ page }) => {
  await page.goto('/shop' + (q ? '' : '?series=v1'))
  await expect(page.locator('.count .eyebrow')).not.toContainText('DEMO V2')
  await page.goto('/demo' + (q ? '' : '?series=v1'))
  await expect(page.locator('#ledger .draws li').first()).toBeVisible({ timeout: 60_000 })
  await shot(page, 'v1-record')
})

test('a real wallet mints one Demo V2 NFT and owns it', async ({ page }, info) => {
  test.skip(process.env.LIVE_NFT_DRAW !== '1' || info.project.name !== 'desktop-chromium', 'set LIVE_NFT_DRAW=1 to mint one NFT')
  const key = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.LIVE_KEYPAIR, 'utf8'))))
  await injectWallet(page, key)
  await page.goto('/shop' + q)
  await page.getByRole('button', { name: 'Connect wallet' }).click()
  await page.getByRole('button', { name: /Draw once for free|Draw again|Retry the same draw/ }).click()
  const result = page.getByRole('region', { name: 'Draw result' })
  await expect(result).toBeVisible({ timeout: 120_000 })
  const store = await page.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith('luster-coin-nft-v2:devnet:')))
  const draws = JSON.parse(store[1]).draws
  const [requestId, saved] = Object.entries(draws).at(-1)
  const drawn = await readDraw(connection, key.publicKey, hex(requestId))
  expect(drawn.owner).toBe(key.publicKey.toBase58())
  expect(drawn.recipient).toBe(key.publicKey.toBase58())
  expect(drawn.asset).toBe(saved.asset)
  await expect(result).toContainText(drawn.name)
  await expect(page.locator('#mine li', { hasText: drawn.name.slice(-3) })).toBeVisible({ timeout: 60_000 })
  writeFileSync('shots/live-v2-draw.json', JSON.stringify({ requestId, sig: saved.sig, ...drawn, uri: undefined }, null, 2))
  await shot(page, 'draw')
})
