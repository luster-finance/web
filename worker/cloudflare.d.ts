declare module "cloudflare:workers" {
  export const env: import("./env").PayEnv & {
    CLIENT_ERROR_MAPS: import("./client-errors").MapBucket
  }
}
