declare module "cloudflare:workers" {
  export const env: import("./env").GachaEnv &
    import("./env").ClientErrorLimits & {
      GA4_MEASUREMENT_ID?: string
      GA4_FRAME_ORIGIN?: string
      CLIENT_ERROR_MAPS: import("./client-errors").MapBucket
    }
}
