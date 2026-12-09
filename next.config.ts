import type { NextConfig } from "next"

// The public demo accepts either spelling. Payment API paths are matched verbatim.
export default { skipTrailingSlashRedirect: true } satisfies NextConfig
