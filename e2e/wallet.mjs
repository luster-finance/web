// Injects a Wallet Standard wallet backed by a test keypair held by the test runner.
import { ed25519 } from '@noble/curves/ed25519'
import { Transaction, VersionedTransaction } from '@solana/web3.js'

export async function injectWallet(page, key, { beforeSign } = {}) {
  await page.exposeFunction('__lusterTestSign', async base64 => {
    if (beforeSign) await beforeSign()
    const bytes = Buffer.from(base64, 'base64')
    // Legacy and v0 wire formats: a v0 message starts with 0x80 after the signature section.
    try {
      const tx = Transaction.from(bytes)
      tx.partialSign(key)
      return tx.serialize({ requireAllSignatures: false }).toString('base64')
    } catch {
      const tx = VersionedTransaction.deserialize(bytes)
      tx.sign([key])
      return Buffer.from(tx.serialize()).toString('base64')
    }
  })
  // Sign-In With Solana and other message signatures (Privy's wallet login uses this).
  await page.exposeFunction('__lusterTestSignMessage', async base64 =>
    Buffer.from(ed25519.sign(Buffer.from(base64, 'base64'), key.secretKey.slice(0, 32))).toString('base64'))
  await page.addInitScript(({ address, bytes }) => {
    const chains = ['solana:testnet', 'solana:devnet']
    const accounts = [{ address, publicKey: new Uint8Array(bytes), chains, features: ['solana:signTransaction', 'solana:signMessage'] }]
    const toB64 = u8 => btoa(Array.from(u8, c => String.fromCharCode(c)).join(''))
    const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0))
    const wallet = {
      version: '1.0.0', name: 'Luster Test Wallet', chains, accounts,
      icon: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=',
      features: {
        'standard:connect': { version: '1.0.0', connect: async () => ({ accounts }) },
        'standard:events': { version: '1.0.0', on: () => () => {} },
        'solana:signTransaction': {
          version: '1.0.0', supportedTransactionVersions: ['legacy', 0],
          signTransaction: (...inputs) => Promise.all(inputs.map(async input =>
            ({ signedTransaction: fromB64(await window.__lusterTestSign(toB64(input.transaction))) }))),
        },
        'solana:signMessage': {
          version: '1.0.0',
          signMessage: (...inputs) => Promise.all(inputs.map(async input =>
            ({ signedMessage: input.message, signature: fromB64(await window.__lusterTestSignMessage(toB64(input.message))) }))),
        },
      },
    }
    const register = ({ register }) => register(wallet)
    window.addEventListener('wallet-standard:app-ready', event => register(event.detail))
    window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: register }))
  }, { address: key.publicKey.toBase58(), bytes: [...key.publicKey.toBytes()] })
}
