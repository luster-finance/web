import {
  breadcrumbsIntegration,
  globalHandlersIntegration,
  init,
  isInitialized,
} from "@sentry/browser"

import { safeBreadcrumb, safeEvent, tunnel } from "./event"

export function startClientErrors() {
  if (isInitialized()) return
  const origin = window.location.origin
  init({
    dsn: "https://public@sentry.invalid/1",
    tunnel,
    release: import.meta.env.VITE_CLIENT_ERROR_RELEASE,
    defaultIntegrations: [globalHandlersIntegration(), breadcrumbsIntegration({ sentry: false })],
    maxBreadcrumbs: 30,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
    },
    sendClientReports: false,
    transportOptions: {
      fetchOptions: { credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" },
    },
    beforeBreadcrumb: (crumb) => safeBreadcrumb(crumb, origin),
    beforeSend: (event) => safeEvent(event, origin),
  })
}
