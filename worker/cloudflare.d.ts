declare module "cloudflare:workers" {
  export const env: import("./env").PayEnv & { TRADE_DEMO?: string; GA4_MEASUREMENT_ID?: string }
}
