"use client"

import { captureException } from "@sentry/browser"
import { useEffect } from "react"
import DefaultGlobalError from "vinext/shims/default-global-error"

export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    captureException(error, { mechanism: { type: "react.error_boundary", handled: true } })
  }, [error])
  return <DefaultGlobalError error={error} />
}
