declare module "cloudflare:workers" {
  export const env: import("./env").PayEnv & { GA4_MEASUREMENT_ID?: string }
}
