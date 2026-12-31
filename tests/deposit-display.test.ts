import { describe, expect, test } from "bun:test"

import { firstTimeWallet, fixtureWallet } from "../scripts/design-review/data"
import { depositRequirement } from "../src/edition/deposit-requirement"
import { depositTarget } from "../src/edition/deposit-target"
import { solBalance } from "../src/edition/wallet-balance-display"
import type { Session } from "../src/privy"
import { connectedWallet } from "../src/wallet-access"

describe("Add SOL amounts", () => {
  test("distinguishes a lamport short, the display threshold, and an exactly funded wallet", () => {
    const required = 3_500_000
    expect(depositRequirement(required, 3_499_999)).toEqual({
      kind: "short",
      amount: "<0.0001 SOL",
    })
    expect(depositRequirement(required, 3_400_001)).toEqual({
      kind: "short",
      amount: "<0.0001 SOL",
    })
    expect(depositRequirement(required, 3_400_000)).toEqual({ kind: "short", amount: "0.0001 SOL" })
    expect(depositRequirement(required, required)).toEqual({ kind: "met" })
    expect(solBalance(3_499_999)).toBe("0.0035 SOL")
    expect(solBalance(required)).toBe("0.0035 SOL")
  })

  test("uses the Profile precision for an ordinary balance without rounding the shortage", () => {
    expect(solBalance(10_000_000)).toBe("0.0100 SOL")
    expect(solBalance(91_502_295)).toBe("0.0915 SOL")
    expect(depositRequirement(100_000_000, 91_502_295)).toEqual({
      kind: "short",
      amount: "0.008497705 SOL",
    })
  })

  test("distinguishes zero from an unreadable balance or an unknown draw requirement", () => {
    const required = 3_500_000
    expect(solBalance(0)).toBe("0.0000 SOL")
    expect(solBalance(null)).toBe("— SOL")
    expect(depositRequirement(required, 0)).toEqual({ kind: "short", amount: "0.0035 SOL" })
    expect(depositRequirement(required, undefined)).toEqual({ kind: "checking" })
    expect(depositRequirement(required, null)).toEqual({ kind: "balance-unavailable" })
    expect(depositRequirement(undefined, 0)).toEqual({ kind: "requirement-unavailable" })
  })
})

test("only the current trade wallet is eligible for Add SOL balance or recipient data", () => {
  const signer = connectedWallet(fixtureWallet, "Phantom")
  const account = { ...signer, client: "phantom" }
  const session = {
    ready: true,
    authenticated: true,
    user: { id: "fixture-buyer", email: null },
    wallet: { kind: "connected", account, signer },
  } satisfies Session

  expect(depositTarget(session, fixtureWallet)).toMatchObject({
    kind: "external-connected",
    balanceAddress: fixtureWallet,
  })
  expect(depositTarget(session, firstTimeWallet)).toEqual({ kind: "unresolved" })
  expect(
    depositTarget(
      { ...session, wallet: { kind: "connecting", account, signer: null } },
      fixtureWallet,
    ),
  ).toMatchObject({ kind: "external-unconfirmed" })
  expect(
    depositTarget(
      {
        ...session,
        wallet: { kind: "connected", account, signer: connectedWallet(firstTimeWallet, "Phantom") },
      },
      fixtureWallet,
    ),
  ).toMatchObject({ kind: "external-unconfirmed" })
  expect(
    depositTarget(
      { ...session, wallet: { ...session.wallet, account: { ...account, client: "privy" } } },
      fixtureWallet,
    ),
  ).toEqual({ kind: "embedded", address: fixtureWallet })
})
