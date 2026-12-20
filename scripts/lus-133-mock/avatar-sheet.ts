// LUS-133 design mock: Jazzicon sheet. The page loads src/avatar.ts bundled for the browser, the same code the header runs.
import { readFileSync, writeFileSync } from "node:fs"

import { chromium, webkit } from "@playwright/test"

const out = new URL("../../docs/evidence/LUS-133/", import.meta.url).pathname
const origin = "http://sheet.local"
const mark = readFileSync(new URL("../../public/brand/mark-ink.svg", import.meta.url), "utf8")
const built = await Bun.build({
  entrypoints: [new URL("../../src/avatar.ts", import.meta.url).pathname],
  target: "browser",
})
const bundle = await built.outputs[0].text()
const addresses = [
  "US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx",
  "cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN",
  "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
  "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS",
  "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs2gq9wR",
]
const short = (a: string) => a.slice(0, 4) + "…" + a.slice(-4)
const logo = (size: number) =>
  `<span class="logo" style="width:${size}px;height:${size}px">${mark}</span>`
// Zoomed rows keep the column order of the rows above, so only the second drawing is labelled there.
const slot = (address: string, size: number, again: boolean, named: boolean) =>
  `<figure${again ? ' class="again"' : ""}><span class="account-avatar" data-address="${address}" style="width:${size}px;height:${size}px"></span><figcaption>${named ? short(address) : "&nbsp;"}<br>${again ? "2回目" : "&nbsp;"}</figcaption></figure>`
const strip = (size: number, label = `${size}px`, named = true) =>
  `<span class="size">${label}</span>${logo(size)}<i></i>${addresses
    .map((a) => slot(a, size, false, named))
    .join("")}<i></i>${slot(addresses[0], size, true, named)}`

const html = `<!doctype html><html lang="ja"><meta charset="utf-8"><style>
body{margin:0;padding:32px;background:#fff;color:#16140F;font:14px/1.5 -apple-system,"Hiragino Sans",sans-serif;width:1200px}
h1{font:400 26px/1.2 Georgia,serif;margin:0 0 4px}h2{font:600 16px/1.3 sans-serif;margin:28px 0 8px}
p{margin:0;color:#6E6A60}code{font:12px ui-monospace,monospace;color:#16140F}
.strip{display:flex;align-items:center;gap:18px;height:84px;padding:0 20px;background:#F6F4EE;border-bottom:1px solid #E3DFD4;margin-top:6px}
.strip.zoom{height:auto;padding:12px 20px;zoom:2;gap:14px}
.size{width:52px;font:500 12px/1 ui-monospace,monospace;color:#6E6A60}
.strip i{width:1px;align-self:stretch;margin:14px 0;background:#E3DFD4}
figure{margin:0;display:grid;justify-items:center;gap:4px}
figcaption{font:400 10px/1.2 ui-monospace,monospace;color:#6E6A60;text-align:center}
.again figcaption{color:#A8823A}
.logo{display:block}.logo svg{display:block;width:100%;height:100%}
/* Same rules as src/style.css: 2px white ring, 1px outline. */
.account-avatar{display:grid;place-items:center;box-sizing:border-box;padding:2px;border-radius:9999px;overflow:hidden;background:#fff;box-shadow:0 0 0 1px #E3DFD4}
#result{margin-top:16px;font:12px/1.6 ui-monospace,monospace;color:#6E6A60}
</style><body>
<h1>LUS-133 アカウントのアバター：Jazzicon</h1>
<p><code>@metamask/jazzicon</code> 2.0.0 の色・形のまま。seed はアドレスを NFKC で正規化して小文字にした UTF-8 のバイト列（MetaMask が Solana のアドレスに使う決め方）。</p>
<p>各行の左端は Luster のマーク（同じ寸法）。右端は 1 列目と同じアドレスを別に描いた 2 回目。背景はヘッダーと同じ neutral #F6F4EE と下罫線 outline。</p>
<h2>実寸</h2>
<div class="strip">${strip(24)}</div>
<div class="strip">${strip(32, "32px<br>メニュー")}</div>
<div class="strip">${strip(40, "40px<br>ヘッダー")}</div>
<h2>2 倍に拡大</h2>
<div class="strip zoom">${strip(24, "24px ×2", false)}</div>
<div class="strip zoom">${strip(32, "32px ×2", false)}</div>
<div id="result"></div>
<script type="module">
import { avatarIcon } from "${origin}/avatar.js"
for (const el of document.querySelectorAll("[data-address]"))
  el.append(avatarIcon(el.dataset.address, parseInt(el.style.width)))
const html = (size, a) => avatarIcon(a, size).outerHTML
const sizes = [24, 32, 40]
const checks = {
  sameAddressSameIcon: sizes.every((s) => html(s, ${JSON.stringify(addresses[0])}) === html(s, ${JSON.stringify(addresses[0])})),
  sixAddressesDistinct: sizes.every((s) => new Set(${JSON.stringify(addresses)}.map((a) => html(s, a))).size === 6),
}
document.getElementById("result").textContent =
  "同じアドレス → 同じ SVG: " + (checks.sameAddressSameIcon ? "一致" : "不一致") +
  "　6 アドレスがすべて異なる: " + (checks.sixAddressesDistinct ? "はい" : "いいえ")
window.checks = checks
</script>
</body></html>`

const report: Record<string, unknown> = {}
for (const [name, engine] of [
  ["chromium", chromium],
  ["webkit", webkit],
] as const) {
  const browser = await engine.launch()
  const page = await browser.newPage({
    viewport: { width: 1264, height: 900 },
    deviceScaleFactor: 2,
  })
  const requests: string[] = []
  page.on("request", (r) => requests.push(r.url()))
  await page.route(`${origin}/**`, (route) =>
    route.fulfill(
      route.request().url().endsWith("/avatar.js")
        ? { contentType: "text/javascript", body: bundle }
        : { contentType: "text/html", body: html },
    ),
  )
  await page.goto(origin + "/")
  await page.waitForFunction(() => "checks" in window)
  report[name] = {
    ...(await page.evaluate(() => (window as unknown as { checks: object }).checks)),
    requests: requests.filter((u) => !u.startsWith(origin)),
  }
  await page.screenshot({ path: `${out}avatar-sheet-${name}.png`, fullPage: true })
  await browser.close()
}
writeFileSync(`${out}avatar-checks.json`, JSON.stringify(report, null, 2) + "\n")
console.log(JSON.stringify(report, null, 2))
