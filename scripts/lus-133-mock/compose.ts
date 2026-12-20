// LUS-133 design mock: labelled before/after boards from the raw shots (all raw shots are DPR 2).
import { readFileSync } from "node:fs"

import { chromium } from "@playwright/test"

const dir = new URL("../../docs/evidence/LUS-133/", import.meta.url).pathname
const raw = (f: string) =>
  "data:image/png;base64," + readFileSync(`${dir}raw/${f}`).toString("base64")
// One crop of a raw shot: css-pixel box (x, y, w, h) shown at `scale`.
const shot = (f: string, label: string, [x, y, w, h]: number[], scale = 1) =>
  `<figure><figcaption>${label}</figcaption><div class="crop" style="width:${w * scale}px;height:${h * scale}px"><img src="${raw(f)}" data-x="${x}" data-y="${y}" data-scale="${scale}"></div></figure>`
const page = (title: string, note: string, body: string, layout = "column") =>
  `<!doctype html><html lang="ja"><meta charset="utf-8"><style>
body{margin:0;padding:28px;background:#fff;color:#16140F;font:14px/1.5 -apple-system,"Hiragino Sans",sans-serif;display:inline-block}
h1{font:600 20px/1.3 sans-serif;margin:0 0 2px}p.note{margin:0 0 16px;color:#6E6A60}
.grid{display:flex;flex-direction:${layout};gap:18px;align-items:flex-start}
figure{margin:0}figcaption{font:600 13px/1.4 sans-serif;margin:0 0 6px}
.crop{position:relative;overflow:hidden;border:1px solid #E3DFD4;border-radius:8px}
.crop img{position:absolute;left:0;top:0;max-width:none}
</style><body><h1>${title}</h1><p class="note">${note}</p><div class="grid">${body}</div>
<script>for (const img of document.images){const s=+img.dataset.scale;img.onload=()=>{img.style.width=img.naturalWidth/2*s+"px";img.style.left=-img.dataset.x*s+"px";img.style.top=-img.dataset.y*s+"px"};if(img.complete)img.onload()}</script></body></html>`

const PC_HEAD = [0, 0, 1440, 110]
const SP_HEAD = [0, 0, 390, 110]
const boards: Record<string, string> = {
  "01-header-pc-before-after": page(
    "ヘッダー PC 1440：変更前 / 変更後",
    "変更前の未ログインは本番 testnet.luster.finance（新しい Playwright セッション）。変更前のログイン済みは本番と同じ release ブランチ ec892c2 をローカルの design-review ビルド（模擬セッション）で表示。変更後はすべてローカル（Chromium）。",
    [
      shot("before-prod-out-pc.png", "変更前・未ログイン（本番）", PC_HEAD, 0.75),
      shot(
        "after-out-chromium-pc.png",
        "変更後・未ログイン：左端にメニュー、地球のボタンを削除。SIGN IN はそのまま",
        PC_HEAD,
        0.75,
      ),
      shot(
        "before-local-in-pc.png",
        "変更前・ログイン済み（ローカル ec892c2）：アカウントが黒丸＋金のコインマーク＝ロゴと同じ形",
        PC_HEAD,
        0.75,
      ),
      shot(
        "after-in-chromium-pc.png",
        "変更後・ログイン済み：アドレスの Jazzicon（白い縁＋outline の枠）",
        PC_HEAD,
        0.75,
      ),
      shot(
        "after-nowallet-chromium-pc.png",
        "変更後・ログイン済みでウォレットがまだない：secondary の線の人のアイコン",
        PC_HEAD,
        0.75,
      ),
    ].join(""),
  ),
  "02-header-sp-before-after": page(
    "ヘッダー SP 390：変更前 / 変更後",
    "1・2 枚目が未ログイン（変更前は本番）、3・4 枚目がログイン済み（変更前はローカル ec892c2）、5 枚目はウォレットのないログイン状態。メニューのボタンとマークの間は 8px。",
    [
      shot("before-prod-out-sp.png", "変更前・未ログイン（本番）", SP_HEAD),
      shot("after-out-chromium-sp.png", "変更後・未ログイン", SP_HEAD),
      shot("before-local-in-sp.png", "変更前・ログイン済み", SP_HEAD),
      shot("after-in-chromium-sp.png", "変更後・ログイン済み（Jazzicon）", SP_HEAD),
      shot("after-nowallet-chromium-sp.png", "変更後・ウォレットなし", SP_HEAD),
    ].join(""),
    "row",
  ),
  "03-menu-pc": page(
    "左端のメニュー PC 1440",
    "左：開いた直後（地球＋今の言語の行）。中：行を押して 4 言語を展開、今の言語にチェック。右：日本語を選んで再読み込みした後（Cookie で保持）。",
    [
      shot("after-menu-chromium-pc.png", "メニューを開く", [100, 0, 520, 330]),
      shot("after-menu-langs-chromium-pc.png", "言語を展開", [100, 0, 520, 330]),
      shot("after-menu-ja-chromium-pc.png", "日本語を選んで再読み込み", [100, 0, 520, 330]),
    ].join(""),
    "row",
  ),
  "04-menu-sp": page(
    "左端のメニュー SP 390",
    "SP も同じドロップダウン。行の高さは 48px。",
    [
      shot("after-menu-chromium-sp.png", "メニューを開く", [0, 0, 390, 400]),
      shot("after-menu-langs-chromium-sp.png", "言語を展開", [0, 0, 390, 400]),
      shot("after-menu-ja-chromium-sp.png", "日本語を選んで再読み込み", [0, 0, 390, 400]),
    ].join(""),
    "row",
  ),
  "05-avatar-in-header": page(
    "ヘッダーとアカウントメニューの中の Jazzicon（同じアドレス US51…ELFx）",
    "左端のロゴ（墨の楕円）と、右端のアカウント（色の円＋白い縁＋outline）を見比べる。ヘッダーは 40px、メニュー内の行は 32px。",
    [
      shot("after-in-chromium-pc.png", "PC ヘッダー", [100, 0, 1240, 70], 0.8),
      shot("after-account-chromium-pc.png", "PC アカウントメニュー", [1000, 0, 330, 260]),
      shot("after-in-chromium-sp.png", "SP ヘッダー", [0, 0, 390, 70]),
      shot("after-account-chromium-sp.png", "SP アカウントのシート", [0, 510, 390, 334]),
    ]
      .map((row) => `<div class="grid" style="flex-direction:row">${row}</div>`)
      .join(""),
  ),
  "06-webkit-vs-chromium": page(
    "Chromium と WebKit の比較（変更後）",
    "同じ状態を両エンジンで撮影した。上 2 段はログイン済みのヘッダー、下 2 段は言語を展開したメニュー。",
    [
      ...["pc", "sp"].map((v) =>
        ["chromium", "webkit"]
          .map((e) =>
            shot(
              `after-in-${e}-${v}.png`,
              `${e} ${v === "pc" ? "PC 1440" : "SP 390"} ログイン済み`,
              v === "pc" ? [0, 0, 1440, 70] : [0, 0, 390, 70],
              v === "pc" ? 0.6 : 1,
            ),
          )
          .join(""),
      ),
      ...["pc", "sp"].map((v) =>
        ["chromium", "webkit"]
          .map((e) =>
            shot(
              `after-menu-langs-${e}-${v}.png`,
              `${e} ${v === "pc" ? "PC 1440" : "SP 390"}`,
              v === "pc" ? [100, 0, 520, 330] : [0, 0, 390, 330],
            ),
          )
          .join(""),
      ),
    ]
      .map((row) => `<div class="grid" style="flex-direction:row">${row}</div>`)
      .join(""),
  ),
}

const browser = await chromium.launch()
const tab = await browser.newPage({ viewport: { width: 800, height: 600 }, deviceScaleFactor: 2 })
for (const [name, html] of Object.entries(boards)) {
  await tab.setContent(html, { waitUntil: "load" })
  await tab.waitForTimeout(300)
  await tab.locator("body").screenshot({ path: `${dir}${name}.png` })
}
await browser.close()
console.log("ok")
