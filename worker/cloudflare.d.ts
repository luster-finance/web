declare module "cloudflare:workers" {
  export const env: import("./env").PayEnv &
    import("./env").GachaEnv & {
      GA4_MEASUREMENT_ID?: string
      GA4_FRAME_ORIGIN?: string
      CLIENT_ERROR_MAPS: import("./client-errors").MapBucket
    }
}
