import { mock } from "bun:test"

import { renderToStaticMarkup } from "react-dom/server"

export async function renderLayout() {
  await mock.module("cloudflare:workers", () => ({ env: {} }))
  await mock.module("next/headers", () => ({ headers: async () => new Headers() }))
  const mode = process.env.MODE
  // The design fixtures read no exchange rates.
  process.env.MODE = "design-review"
  try {
    const { default: Layout } = await import("../../src/app/layout")
    return renderToStaticMarkup(await Layout({ children: null }))
  } finally {
    if (mode === undefined) delete process.env.MODE
    else process.env.MODE = mode
  }
}
