import type { NextConfig } from "next"

// The public demo accepts either spelling. Payment API paths are matched verbatim.
export default {
  skipTrailingSlashRedirect: true,
  // Public metadata only depends on the route and query. Send it in the first HTML head.
  htmlLimitedBots: /.*/,
} satisfies NextConfig
