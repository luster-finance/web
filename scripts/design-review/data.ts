// Isolated UI fixtures. Vite includes this module only in design-review builds.
import { recordedDraw } from "../../src/gacha/recorded-draw"
import { asset, assets } from "../../src/inventory/v3"

export const fixtureWallet = "US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx"
export const sample = { ...recordedDraw, owner: fixtureWallet, poolBefore: 100 }
export const alternateSample = {
  ...sample,
  serial: 62,
  name: asset(62).name,
  replayed: 62,
  asset: "5842jNQd5C7pWXFxcDu3kQ5XtgqH5st25tf2ZBjYaKg8",
  receipt: "5ByKsfsdfVR3ecWU3XDy3GrJ8r3UkwZqeJKgcZn9Kezq",
  randomness: "5Ftd1yLeFniGnhkyUpYtL9d4P1FgS1FfChzLfwpk4zKY",
  requestSig: undefined,
  settleSig: null,
  sequence: 1,
  indexed: { ...sample.indexed, to: fixtureWallet },
}
export const pool = "EUr22n9XtnfKPqJoZCQNj4W1fLQ3TEY5QHpWQ3t9svsr"
export const available = assets.map((c) => c.serial).filter((n) => n !== sample.serial)
// Three settled draws for the recent-pulls ticker, few enough that it repeats them to fill the row. Built per
// request: a Worker reads the clock only inside a request.
export const recent = () =>
  [sample.serial, 62, 15].map((serial, i) => ({
    kind: "settle",
    ok: true,
    serials: [serial],
    signature: `design-review-${serial}`,
    blockTime: Math.floor(Date.now() / 1000) - 3600 * (i + 1),
  }))
export const states = [
  ["残高あり / Funded", "/?review=funded"],
  ["残高なし / Empty", "/?review=empty"],
  ["入金・コピー / Deposit", "/?review=deposit"],
  ["着金を試す / Simulate arrival", "/?review=arrival"],
  ["抽選承認 / Approval", "/?review=approval"],
  ["開封前 / Sealed", "/?review=sealed"],
  ["開封動画 / Opening", "/?review=opening"],
  ["別の当選結果 / Second winner", "/?review=opening-alt"],
  ["受領・Draw again / Result", "/?review=result"],
  ["Profileの履歴 / History", "/profile?review=history"],
  ["長い残高 / Long balance", "/?review=long"],
  ["Market", "/market?review=funded"],
  ["単品 / Coin", "/coins/10?review=funded"],
  ["ログイン前 → Draw now / Signed out", "/?review=guest"],
  ["認証前 / Signed out", "/?review=auth-out"],
  ["認証確認中 / Loading", "/?review=auth-loading"],
  ["認証後 / Signed in", "/?review=auth-in"],
  ["認証復元 / Delayed session restore", "/?review=restoring"],
  ["ログイン失敗 / Sign-in failure", "/?review=auth-error"],
  ["ログアウト失敗 / Sign-out failure", "/?review=logout-error"],
  ["見積もり失敗 / Quote failure", "/?pay=1&review=quote-error"],
  ["支払い失敗 / Payment failure", "/?pay=1&review=payment-error"],
  ["抽選失敗 / Draw failure", "/?review=draw-error"],
] as const
