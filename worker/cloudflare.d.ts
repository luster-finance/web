declare module "cloudflare:workers" {
  export const env: import("./env").PayEnv & { TRADE_DEMO?: string }
}
