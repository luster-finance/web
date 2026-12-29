import { expect, test } from "bun:test"

import { privyAppId } from "../src/privy-app"

test("only the public origin uses the public sign-in app", () => {
  const publicApp = "cmxg0cqis00lw0gjtz1oy8b28"
  const checkApp = "cmy8ch4rg01tr0gi3skg7ozay"
  const origins = {
    "https://testnet.luster.finance": publicApp,
    "http://localhost:5173": checkApp,
    "http://127.0.0.1:5180": checkApp,
    "https://pr-preview.yamadaasuma.workers.dev": checkApp,
    "http://testnet.luster.finance": checkApp,
    "https://testnet.luster.finance.example.com": checkApp,
  }

  expect(Object.entries(origins).map(([origin]) => [origin, privyAppId(origin)])).toEqual(
    Object.entries(origins),
  )
})
