// The purchase screens the pull request preview can open by URL. Shared by the page, its list and the tests.
import { balanceForDraw } from "../../src/edition/draw-balance"
import { drawPrice } from "../../src/gacha/draw-price"
import type { PurchaseState } from "../../src/gacha/purchase-view"

const price = drawPrice()!
const signature = "2".repeat(88)
const own = (stage: string, unread = false) => ({ stage, paid: price, signature, unread })

/** What the buyer pays besides the price: rent for the ticket and proof accounts, and the transaction fee. */
export const rentPerByte = 2_575
export function sampleCost() {
  const accounts = [381, 505]
  const overhead = 128
  const signatures = 2
  const rent = accounts.reduce((sum, bytes) => sum + (bytes + overhead) * rentPerByte, 0)
  return rent + signatures * 5_000
}

/** What the sample wallet holds. The amount that decides is the page's own. */
const needed = balanceForDraw(price, { cost: sampleCost(), reserve: 128 * rentPerByte })
export const balances = {
  enough: { label: "足りる", lamports: 420_000_000 },
  short: { label: "境のすぐ下", lamports: needed - 1 },
  "short-threshold": { label: "0.0001 SOL不足", lamports: needed - 100_000 },
  exact: { label: "必要額と同額", lamports: needed },
  hundredth: { label: "0.0100 SOL", lamports: 10_000_000 },
  rounded: { label: "0.091502295 SOL", lamports: 91_502_295 },
  empty: { label: "0", lamports: 0 },
  unreadable: { label: "読めない", lamports: null },
} as const
export type Balance = keyof typeof balances
export const isBalance = (name: string | null): name is Balance =>
  name !== null && Object.hasOwn(balances, name)

export type Scenario = { number: string; label: string; state: Partial<PurchaseState> }
export const scenarios = {
  ready: { number: "01", label: "購入できる", state: {} },
  busy: { number: "02", label: "ほかの人が抽選中", state: { pool: "busy" } },
  "refused-busy": {
    number: "03",
    label: "断られた後、ほかの人が抽選中",
    state: { pool: "busy", after: { kind: "refused" } },
  },
  "refused-ready": {
    number: "04",
    label: "断られた後、受付が空いている",
    state: { after: { kind: "refused" } },
  },
  "sold-out": { number: "05", label: "売り切れ", state: { pool: "soldOut" } },
  "refused-sold-out": {
    number: "05",
    label: "断られた後、売り切れ",
    state: { pool: "soldOut", after: { kind: "refused" } },
  },
  "not-open": { number: "06", label: "設定が終わる前", state: { pool: "notOpen" } },
  paused: { number: "06", label: "受付を自動で止めている", state: { intake: "paused" } },
  "refused-not-open": {
    number: "06",
    label: "断られた後、準備中",
    state: { pool: "notOpen", after: { kind: "refused" } },
  },
  unreadable: { number: "07", label: "受付可否を読めない", state: { pool: "unreadable" } },
  "cost-unreadable": { number: "07", label: "金額を計算できない", state: { cost: null } },
  "refused-unreadable": {
    number: "07",
    label: "断られた後、読めない",
    state: { pool: "unreadable", after: { kind: "refused" } },
  },
  checking: { number: "08", label: "受付可否を再確認中", state: { checking: true } },
  wallet: {
    number: "09",
    label: "ウォレットの承認待ち",
    state: { own: { stage: "wallet", paid: price } },
  },
  confirming: { number: "10", label: "購入の確定待ち", state: { own: own("sent") } },
  drawing: { number: "11", label: "抽選中", state: { own: own("drawing") } },
  "result-unknown": {
    number: "12",
    label: "購入後に結果を読めない",
    state: { own: own("drawing", true) },
  },
  refunding: { number: "13", label: "期限切れ・返金処理中", state: { own: own("refunding") } },
  refunded: {
    number: "14",
    label: "返金済み",
    state: { after: { kind: "refunded", paid: price, signature } },
  },
  cancelled: { number: "15", label: "署名を取り消した", state: { after: { kind: "cancelled" } } },
  preparing: {
    number: "16",
    label: "押した後の確認中",
    state: { own: { stage: "preparing", paid: price } },
  },
  "closed-history-unavailable": {
    number: "18",
    label: "購入確定済み・取引履歴を読めない",
    state: { own: own("resultUnavailable", true) },
  },
  "legacy-reload": {
    number: "19",
    label: "見積もりのために再読み込みが必要",
    state: { quoteIssue: "reload" },
  },
  "clock-paused": {
    number: "20",
    label: "ネットワークの時計の遅れで受付停止",
    state: { quoteIssue: "paused" },
  },
  "checking-result": {
    number: "17",
    label: "購入後の結果を再確認中",
    state: { own: own("drawing", true), checking: true },
  },
  "signature-timeout": {
    number: "18",
    label: "ウォレットの署名待ちが時間切れ",
    state: { after: { kind: "signatureTimeout" } },
  },
} as const satisfies Record<string, Scenario>
export type ScenarioName = keyof typeof scenarios
export const isScenario = (name: string | null): name is ScenarioName =>
  name !== null && Object.hasOwn(scenarios, name)

/** What the pool says when the contract refuses the sample purchase. `twice` refuses the next one as well. */
export const refusals = {
  busy: "ほかの人が抽選中になる",
  ready: "空いている",
  twice: "続けて2回断られる",
  "sold-out": "売り切れになる",
  "not-open": "準備中になる",
  unreadable: "読めなくなる",
} as const
export type Refusal = keyof typeof refusals

/** How a sample purchase ends when nothing refuses it. */
export const endings = {
  delivered: "コインが届く",
  refunded: "返金される",
  expired: "送信の期限が切れる",
  unknown: "結果を読めない",
  unprepared: "見積もりを用意できない(ウォレットは開かない)",
  "wallet-error": "署名時にウォレットでエラーが出る",
} as const
export type Ending = keyof typeof endings

export const checks = {
  matched: "一致した",
  unchecked: "照合していない",
  mismatched: "一致しない",
  checking: "照合の途中",
} as const
export type Check = keyof typeof checks

export const drawProofs = {
  checking: "抽選の証明を確認中",
  unavailable: "抽選の証明を検証できない",
  mismatch: "抽選の証明が購入記録と一致しない",
} as const
export type DrawProof = keyof typeof drawProofs
export const isDrawProof = (name: string | null): name is DrawProof =>
  name !== null && Object.hasOwn(drawProofs, name)
