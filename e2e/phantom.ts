// Phantom as its in-app browser injects it, and the sign-in service, both answered inside the browser context. The
// page runs the real Privy SDK. Nothing here holds a key: a message gets its hash as the signature, which the
// sign-in service compares, and a transaction gets none.
//
// From Phantom's documentation (docs.phantom.com/solana): `window.phantom.solana`, `isPhantom`, `isConnected`,
// `connect({ onlyIfTrusted })`, the `connect`, `disconnect` and `accountChanged` events, and the error codes.
// From the Wallet Standard reference wallet (anza-xyz/wallet-standard, packages/wallets/ghost): `standard:connect`
// answers with the account it holds and asks the provider only without one, and only `disconnect` clears it.
// From a report of the real app on Devnet (aomi-labs/aomi#856): the words that refuse a sign-in message for another
// chain, without showing it. Its code is not in the report; -32000 is what Phantom's list gives an invalid message.
// Assumed, not seen in the real app: Phantom registers such a wallet, and `drop("silent")` can happen to it.
import { createHash } from "node:crypto"

import type { Page } from "@playwright/test"
import type { PublicKey } from "@solana/web3.js"
import type { WalletEventsWindow, WindowAppReadyEventAPI, Wallet } from "@wallet-standard/base"

import { privyAppId } from "../src/privy-app"

export const phantomUserAgent =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Phantom/ios/26.1.0"

export type PhantomControl = {
  /** Ends the connection inside the app. A silent end reaches the page only through the next refused request. */
  drop(how: "event" | "silent"): void
  /** What `connect` does next. */
  mode: "approve" | "refuse" | "fail"
  /** Whether `disconnect` works. A failure leaves the page with the account it holds. */
  disconnect: "works" | "fails"
  /** The network the buyer switched the app to. */
  network: "mainnet" | "devnet"
  /** What the buyer does with the next signature request. "hold" leaves it open until `answer`. */
  sign: "approve" | "decline" | "hold"
  answer(): void
}
declare global {
  interface Window {
    phantomTest: PhantomControl
    phantomAsked(what: string): Promise<void>
    phantomHash(message: string): Promise<number[]>
  }
}

const hash = (message: string) => createHash("sha512").update(message).digest()

export async function injectPhantom(
  page: Page,
  key: PublicKey,
  { standard = true, name = "Phantom" }: { standard?: boolean; name?: string } = {},
) {
  const asked: string[] = []
  await page.exposeFunction("phantomAsked", (what: string) => void asked.push(what))
  await page.exposeFunction("phantomHash", (message: string) => [...hash(message)])
  await page.addInitScript(
    ({ address, bytes, standard, name }) => {
      if (window !== window.top) return
      const trusted = "phantom-test-trusted"
      const failure = (code: number, message: string) => Object.assign(new Error(message), { code })
      const publicKey = {
        toBase58: () => address,
        toString: () => address,
        toBytes: () => new Uint8Array(bytes),
      }
      const listeners: Record<string, (() => void)[]> = {}
      const emit = (event: string) => listeners[event]?.forEach((listener) => listener())
      // The app holds the connection. The page only knows what the provider last told it.
      let connection = false
      const provider = {
        isPhantom: true,
        publicKey: null as typeof publicKey | null,
        get isConnected() {
          return this.publicKey !== null
        },
        on: (event: string, listener: () => void) => void (listeners[event] ??= []).push(listener),
        async connect(options?: { onlyIfTrusted?: boolean }) {
          await window.phantomAsked(options?.onlyIfTrusted ? "connect if trusted" : "connect")
          if (options?.onlyIfTrusted && !localStorage.getItem(trusted))
            throw failure(4001, "User rejected the request.")
          if (control.mode === "refuse") throw failure(4001, "User rejected the request.")
          if (control.mode === "fail") throw failure(-32603, "Internal error")
          localStorage.setItem(trusted, "true")
          connection = true
          provider.publicKey = publicKey
          emit("connect")
          return { publicKey }
        },
        async disconnect() {
          await window.phantomAsked("disconnect")
          if (control.disconnect === "fails") throw failure(4100, "Unauthorized")
          connection = false
          provider.publicKey = null
          emit("disconnect")
        },
        async request(what: "signMessage" | "signTransaction", message?: Uint8Array) {
          const chain = /^Chain ID: (?:solana:)?(\w+)$/m.exec(
            new TextDecoder().decode(message),
          )?.[1]
          const problem = !connection
            ? " refused"
            : chain && chain !== control.network
              ? ` for ${chain} refused`
              : ""
          await window.phantomAsked(what + (problem || (chain === "devnet" ? " for devnet" : "")))
          if (!connection)
            throw failure(
              4100,
              "The requested method and/or account has not been authorized by the user.",
            )
          if (problem)
            throw failure(
              -32000,
              "the app's signature request cannot be shown as the chain ID does not match the provided chain ID for verification",
            )
          if (control.sign === "hold")
            await new Promise<void>((resolve) => (control.answer = resolve))
          if (control.sign === "decline") throw failure(4001, "User rejected the request.")
        },
      }
      const control: PhantomControl = {
        mode: "approve",
        network: "mainnet",
        disconnect: "works",
        sign: "approve",
        answer() {},
        drop(how) {
          connection = false
          if (how === "silent") return
          provider.publicKey = null
          emit("disconnect")
        },
      }
      window.phantomTest = control
      Object.assign(window, { phantom: { solana: provider }, solana: provider })
      if (!standard) return

      const chains = ["solana:mainnet", "solana:devnet", "solana:testnet"] as const
      type Account = Wallet["accounts"][number]
      let account: Account | null = null
      const changes = new Set<(change: { accounts: Account[] }) => void>()
      const accounts = () => (account ? [account] : [])
      const changed = () => changes.forEach((listener) => listener({ accounts: accounts() }))
      const connected = () => {
        if (!provider.publicKey || account) return
        account = {
          address,
          publicKey: new Uint8Array(bytes),
          chains,
          features: ["solana:signTransaction", "solana:signMessage"],
        }
        changed()
      }
      const disconnected = () => {
        if (!account) return
        account = null
        changed()
      }
      provider.on("connect", connected)
      provider.on("disconnect", disconnected)
      provider.on("accountChanged", () => (provider.publicKey ? connected() : disconnected()))
      const own = (used: Account | undefined) => {
        if (!account) throw new Error("not connected")
        if (used !== account) throw new Error("invalid account")
      }
      const wallet = {
        name,
        version: "1.0.0",
        icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=",
        chains,
        get accounts() {
          return accounts()
        },
        features: {
          "standard:connect": {
            version: "1.0.0",
            async connect({ silent }: { silent?: boolean } = {}) {
              if (!account) await provider.connect(silent ? { onlyIfTrusted: true } : undefined)
              connected()
              return { accounts: accounts() }
            },
          },
          "standard:disconnect": { version: "1.0.0", disconnect: () => provider.disconnect() },
          "standard:events": {
            version: "1.0.0",
            on(_: string, listener: (change: { accounts: Account[] }) => void) {
              changes.add(listener)
              return () => changes.delete(listener)
            },
          },
          "solana:signMessage": {
            version: "1.0.0",
            async signMessage(input: { account: Account; message: Uint8Array }) {
              own(input.account)
              await provider.request("signMessage", input.message)
              const signature = await window.phantomHash(new TextDecoder().decode(input.message))
              return [{ signedMessage: input.message, signature: new Uint8Array(signature) }]
            },
          },
          "solana:signTransaction": {
            version: "1.0.0",
            supportedTransactionVersions: ["legacy", 0],
            async signTransaction(input: { account: Account }) {
              own(input.account)
              await provider.request("signTransaction")
              // The buyer never answers: the tests stop at the signature request.
              return new Promise(() => {})
            },
          },
        },
      } satisfies Wallet
      const register = (api: WindowAppReadyEventAPI) => api.register(wallet)
      ;(window as unknown as WalletEventsWindow).addEventListener(
        "wallet-standard:app-ready",
        (event) => register(event.detail),
      )
      window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }))
    },
    { address: key.toBase58(), bytes: [...key.toBytes()], standard, name },
  )
  return asked
}

// The app's public settings, as the service returns them to every visitor.
export const app = {
  id: "cmy8ch4rg01tr0gi3skg7ozay",
  name: "Luster",
  legal_name: null,
  logo_url: "https://luster.finance/brand/avatar-ink-400.png",
  icon_url: null,
  terms_and_conditions_url: null,
  privacy_policy_url: null,
  require_users_accept_terms: null,
  theme: "System",
  accent_color: "#16140F",
  show_wallet_login_first: false,
  allowed_domains: [],
  allowed_native_app_ids: [],
  allowed_native_app_url_schemes: [],
  wallet_auth: true,
  email_auth: true,
  sms_auth: false,
  guest_auth: false,
  solana_wallet_auth: true,
  external_wallets_for_signup_enabled: true,
  telegram_auth: false,
  telegram_seamless_auth_enabled: false,
  disable_plus_emails: false,
  merge_accounts_by_email: true,
  google_oauth: false,
  twitter_oauth: false,
  discord_oauth: false,
  github_oauth: false,
  tiktok_oauth: false,
  line_oauth: false,
  twitch_oauth: false,
  linkedin_oauth: false,
  apple_oauth: false,
  spotify_oauth: false,
  instagram_oauth: false,
  telegram_oauth: false,
  farcaster_auth: false,
  passkey_auth: false,
  passkeys_for_signup_enabled: false,
  custom_jwt_auth: false,
  allowlist_enabled: false,
  allowlist_config: { error_title: null, error_detail: null, cta_text: null, cta_link: null },
  custom_oauth_providers: [],
  wallet_connect_cloud_project_id: "phantom-test",
  custom_api_url: null,
  embedded_wallet_config: {
    create_on_login: "off",
    ethereum: { create_on_login: "off" },
    solana: { create_on_login: "off" },
    user_owned_recovery_options: ["user-passcode"],
    require_user_password_on_create: false,
    require_user_owned_recovery_on_create: false,
    mode: "user-controlled-server-wallets-only",
  },
  enforce_wallet_uis: true,
  legacy_wallet_ui_config: false,
  fiat_on_ramp_enabled: false,
  captcha_enabled: false,
  enabled_captcha_provider: null,
  twitter_oauth_on_mobile_enabled: true,
  mfa_methods: [],
  max_linked_wallets_per_user: 20,
  farcaster_link_wallets_enabled: false,
  whatsapp_enabled: false,
  smart_wallet_config: { enabled: false },
  data_classification: "public",
}

/** Answers every call to the wallet frame, as Privy's own frame does once it is ready. */
const walletFrame = `<!doctype html><title>Wallet fixture</title><script>
  addEventListener("message", ({ data: { id, event }, origin }) =>
    parent.postMessage({ id, event, data: { signature: "fixture" } }, origin))
</script>`

/**
 * Answers Privy's service for one buyer who signs in with `key`. A request it does not know fails the test.
 * With `embedded`, `key` is the wallet Privy made for a buyer who uses email, and `embedded` signs for it in base64.
 */
export async function servePrivy(
  page: Page,
  key: PublicKey,
  {
    baseURL,
    embedded,
    appId = baseURL ? privyAppId(new URL(baseURL).origin) : app.id,
  }: {
    baseURL: string | undefined
    embedded?: (transaction: string) => string
    appId?: string
  },
) {
  const asked: string[] = []
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")
  const email = "buyer@example.com"
  let nonce = 0
  // The service signs in only the message it was sent with, for this site, this account and its last nonce.
  const signedIn = ({ message, signature }: { message: string; signature: string }) =>
    hash(message).toString("base64") === signature &&
    message.startsWith(`${new URL(page.url()).host} wants you to sign in`) &&
    message.includes(`\n${key.toBase58()}\n`) &&
    message.includes(`\nNonce: phantomtest${nonce}\n`)
      ? session()
      : null
  const session = (byEmail = false) => {
    const at = Math.floor(Date.now() / 1000)
    const token = [
      part({ alg: "ES256", typ: "JWT" }),
      part({
        aud: appId,
        sub: "did:privy:phantom-test",
        iss: "privy.io",
        iat: at,
        exp: at + 3600,
      }),
      "unsigned",
    ].join(".")
    return {
      user: {
        id: "did:privy:phantom-test",
        created_at: at,
        is_guest: false,
        has_accepted_terms: false,
        mfa_methods: [],
        linked_accounts: [
          ...(byEmail
            ? [
                {
                  type: "email",
                  address: email,
                  verified_at: at,
                  first_verified_at: at,
                  latest_verified_at: at,
                },
              ]
            : []),
          {
            type: "wallet",
            address: key.toBase58(),
            chain_type: "solana",
            ...(embedded
              ? {
                  id: "embedded-test",
                  wallet_client: "privy",
                  wallet_client_type: "privy",
                  connector_type: "embedded",
                  recovery_method: "privy-v2",
                  wallet_index: 0,
                }
              : {
                  wallet_client: "unknown",
                  wallet_client_type: "Phantom",
                  connector_type: "solana_adapter",
                }),
            verified_at: at,
            first_verified_at: at,
            latest_verified_at: at,
          },
        ],
      },
      token,
      privy_access_token: token,
      refresh_token: "phantom-test",
      session_update_action: "set",
      is_new_user: false,
    }
  }
  let last = () => session()
  const answers: Record<string, (body: never) => object | null> = {
    "POST /api/v1/siws/init": () => ({
      nonce: `phantomtest${++nonce}`,
      address: key.toBase58(),
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    }),
    "POST /api/v1/siws/authenticate": signedIn,
    "POST /api/v1/passwordless/init": () => ({ success: true }),
    "POST /api/v1/passwordless/authenticate": () => (last = () => session(true))(),
    "POST /api/v1/sessions": () => last(),
    "POST /api/v1/sessions/logout": () => ({}),
    "POST /api/v1/analytics_events": () => ({}),
    "POST /api/v1/wallets/embedded-test/rpc": ({ params }: { params: { transaction: string } }) =>
      embedded
        ? {
            method: "signTransaction",
            data: { signed_transaction: embedded(params.transaction), encoding: "base64" },
          }
        : null,
  }
  await page.route("https://auth.privy.io/**", async (route) => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    const headers = {
      "access-control-allow-origin": new URL(page.url()).origin,
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": request.headers()["access-control-request-headers"] ?? "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
    }
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers })
    if (pathname.endsWith("/embedded-wallets"))
      return route.fulfill({
        contentType: "text/html",
        body: embedded ? walletFrame : "<!doctype html><title>Wallet fixture</title>",
      })
    const name = `${request.method()} ${pathname}`
    if (!name.endsWith("analytics_events")) asked.push(name)
    if (name === `GET /api/v1/apps/${appId}`)
      return route.fulfill({ headers, json: { ...app, id: appId } })
    const answer = answers[name]
    if (!answer) return route.fulfill({ status: 404, headers, json: { error: `No ${name}` } })
    const json = answer(request.postDataJSON() as never)
    return json
      ? route.fulfill({ headers, json })
      : route.fulfill({ status: 401, headers, json: { error: "Invalid signature" } })
  })
  await page.route("https://explorer-api.walletconnect.com/**", (route) => route.abort())
  await page.route("https://luster.finance/**", (route) => route.abort())
  return asked
}
