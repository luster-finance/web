import { expect, test } from "bun:test"

import { displayedSol, mayHideDrawWalletUI } from "../src/gacha/draw-wallet-ui"

test("the displayed fee can be read in all supported languages", () => {
  for (const text of ["≈0.003 SOL", "約0.003 SOL", "约 0.003 SOL", "약 0.003\u00a0SOL"])
    expect(displayedSol(text)).toBe(3_000_000)
})

const shown = { price: 120_000, cost: 3_000_000 }

test("an amount is available for comparison only when the display has a number in SOL", () => {
  expect(displayedSol("0.00012 SOL")).toBe(120_000)
  expect(displayedSol("≈0.003 SOL")).toBe(3_000_000)
  expect(displayedSol("≈ 0.003\u00a0SOL")).toBe(3_000_000)
  for (const text of ["", "—", "≈— SOL", "0.003 USDC"]) expect(displayedSol(text)).toBeNull()
})

test("a draw always asks for confirmation when either amount was missing", () => {
  expect(mayHideDrawWalletUI(undefined, shown.price, shown.cost)).toBe(false)
  expect(mayHideDrawWalletUI({ ...shown, cost: null }, shown.price, shown.cost)).toBe(false)
  expect(mayHideDrawWalletUI({ ...shown, price: null }, shown.price, shown.cost)).toBe(false)
})

test("only an increase at the precision the buyer saw calls for confirmation", () => {
  expect(mayHideDrawWalletUI(shown, shown.price, 3_049_999)).toBe(true)
  expect(mayHideDrawWalletUI(shown, shown.price, 3_050_000)).toBe(false)
  expect(mayHideDrawWalletUI(shown, shown.price - 1, shown.cost - 70_000)).toBe(true)
  expect(mayHideDrawWalletUI(shown, shown.price + 1, shown.cost)).toBe(false)
})
