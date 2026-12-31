import { packConditions } from "./pack-conditions"
import { balances, checks, drawProofs, endings, refusals, scenarios } from "./purchase-scenarios"

const languages = { ja: "日本語", en: "English", "zh-CN": "简体中文", ko: "한국어" }

function item(label: string, path: string, params: Record<string, string>) {
  const links = Object.entries(languages).map(([lang, name]) => {
    const href = `${path}?${new URLSearchParams({ ...params, lang })}`.replaceAll("&", "&amp;")
    return `<a href="${href}">${name}</a>`
  })
  return `<li>${label}<br>${links.join(" ")}</li>`
}
const list = (items: string[]) => `<ul>${items.join("")}</ul>`

/** Every purchase screen of the preview, with one link per language. */
export const purchaseList =
  () => `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Luster · 購入画面の確認</title><style>body{max-width:44rem;margin:auto;padding:24px;background:#f6f4ee;color:#16140f;font:16px/1.6 system-ui}a{display:inline-block;margin-right:12px;padding:6px 0;color:inherit}li{margin:10px 0}</style><h1>購入画面の確認</h1><p>模擬データの画面です。ウォレットの接続、署名、送金はありません。費用、在庫、取引は見本の値です。</p>
<h2>全画面パックの確認</h2>${list(
    Object.entries(packConditions).map(([review, { label }]) =>
      item(label, "/", { purchase: "ready", review }),
    ),
  )}
<h2>購入パネルの状態</h2>${list(
    Object.entries(scenarios).map(([name, { number, label }]) =>
      item(`${number} ${label}`, "/", { purchase: name }),
    ),
  )}
<h2>保管料の返還案内</h2>${list([
    item("切替前の費用・返金", "/", { purchase: "refunded", rent: "before" }),
    item("切替後の費用・返金", "/", { purchase: "refunded", rent: "returned" }),
    item("切替前のProof", "/", { check: "matched", rent: "before" }),
    item("切替後のProof", "/", { check: "matched", rent: "returned" }),
  ])}
<h2>トースト</h2><p>T1だけが自動で消えます。T3は、押した時だけ出ます。</p>${list([
    item("T1 断られた後、もう引ける", "/", { purchase: "refused-ready" }),
    item("T2 断られた後、まだ引けない(ほかの人が抽選中)", "/", { purchase: "refused-busy" }),
    item("T2 断られた後、まだ引けない(売り切れ)", "/", { purchase: "refused-sold-out" }),
    item("T2 断られた後、まだ引けない(準備中)", "/", { purchase: "refused-not-open" }),
    item("T2 断られた後、受付可否を読めない", "/", { purchase: "refused-unreadable" }),
    item("T3 押したが、受付可否を読めない", "/", { purchase: "unreadable", press: "1" }),
    item("T4 購入後に結果を読めない", "/", { purchase: "result-unknown" }),
    item("T5 購入済み・結果を確認できない", "/", { purchase: "closed-history-unavailable" }),
    item("T6 返金済み(返金額と本文)", "/", { purchase: "refunded" }),
    item("T7 ウォレットから返事がない", "/", { purchase: "signature-timeout" }),
    item("T8 外部ウォレットで署名が終わらない(承認画面でCancel)", "/", {
      purchase: "ready",
      wallet: "external",
    }),
  ])}
<h2>押してから終わるまで</h2><p>「今すぐ引く」を押し、模擬の承認画面で選びます。</p>${list(
    Object.entries(endings).map(([ending, label]) =>
      item(label, "/", { purchase: "ready", ending }),
    ),
  )}
<h2>メールかGoogleでログインした人</h2><p>「今すぐ引く」を押します。押した時に価格と費用が見えていて、額が上がらなければ、承認画面は出ません。結果の「もう一度引く」も同じです。</p>${list(
    [
      item("メールかGoogleでログインした人の購入(確認画面なし)", "/", {
        purchase: "ready",
        login: "email",
      }),
      item("費用が見える前に押す(1回目は承認画面が出る)", "/", {
        purchase: "ready",
        login: "email",
        fee: "late",
      }),
      item("押した後に費用が上がる(承認画面が出る)", "/", {
        purchase: "ready",
        login: "email",
        fee: "raised",
      }),
      item(
        "署名が時間切れになった(押さなくても案内が出て、約5秒後に「もう一度引けます」が付く)",
        "/",
        {
          purchase: "signature-timeout",
          login: "email",
        },
      ),
    ],
  )}
<h2>結果画面で費用が出ていない時</h2><p>コインが届いた結果画面から始まります。パックは自動で飛ばします。「もう一度引く」を押すと、読み込み中の時は費用が読めて承認画面が出ます。「—」の時は読めないままで、購入は始まらず案内が出ます。</p>${list(
    [
      item("費用が読み込み中のまま(外部のウォレットの人)", "/", {
        purchase: "ready",
        review: "draw-again",
        fee: "pending",
      }),
      item("費用が「—」のまま(外部のウォレットの人)", "/", {
        purchase: "ready",
        review: "draw-again",
        fee: "unavailable",
      }),
      item("費用が読み込み中のまま(メールかGoogleでログインした人)", "/", {
        purchase: "ready",
        review: "draw-again",
        fee: "pending",
        login: "email",
      }),
      item("費用が「—」のまま(メールかGoogleでログインした人)", "/", {
        purchase: "ready",
        review: "draw-again",
        fee: "unavailable",
        login: "email",
      }),
    ],
  )}
<h2>待っている間に別の画面を開く</h2><p>押して承認した後、20秒のうちに、最近の抽選からコインを開いて待ちます。</p>${list(
    [item("コインのシートを開いて待つ", "/", { purchase: "ready", wait: "20" })],
  )}
<h2>残高が足りない時</h2><p>「今すぐ引く」を押します。足りない時だけAdd SOLが開き、ウォレットは開きません。</p>${list(
    [
      ...Object.entries(balances).map(([balance, { label }]) =>
        item(`残高: ${label}`, "/", {
          purchase: "ready",
          balance,
          ...((balance === "empty" || balance === "short") && { login: "email" }),
        }),
      ),
      item("残高は0、外部ウォレット", "/", {
        purchase: "ready",
        balance: "empty",
        wallet: "external",
      }),
      item("残高は0、売り切れ(Add SOLは開かない)", "/", { purchase: "sold-out", balance: "empty" }),
    ],
  )}
<h2>承認の後に断られる</h2>${list(
    Object.entries(refusals).map(([refused, label]) =>
      item(label, "/", { purchase: "ready", refused }),
    ),
  )}
<h2>抽選結果のProof</h2>${list([
    ...Object.entries(checks).map(([check, label]) => item(label, "/", { check })),
    ...Object.entries(drawProofs).map(([drawProof, label]) =>
      item(label, "/", { "draw-proof": drawProof }),
    ),
  ])}
<h2>マイページの抽選履歴のProof</h2>${list(
    Object.entries(checks)
      .filter(([check]) => check !== "checking")
      .map(([check, label]) => item(label, "/profile", { check })),
  )}
<h2>マイページの抽選履歴の返金済みの行</h2>${list([
    item("返金済みと、届いたコイン", "/profile", { check: "matched", ending: "refunded" }),
  ])}
<h2>マイページの未開封のパック</h2><p>コインの1枚目と抽選履歴の1行目に出ます。押すとガチャで開きます。見本は購入を保存しないので、読み直すと未開封に戻ります。</p>${list(
    [
      item("初めての購入", "/profile", { pack: "unopened", coins: "none" }),
      item("コインを持っている人", "/profile", { pack: "unopened", check: "matched" }),
    ],
  )}
<h2>コイン詳細のProofタブ</h2>${list([item("限界の説明の全文", "/", { purchase: "ready", coin: "10" })])}</html>`
