// LUS-133 design mock: avatar comparison sheet. Every avatar comes from src/avatar.ts, the same code the header runs.
import { readFileSync } from "node:fs"

import { chromium, webkit } from "@playwright/test"

import { avatarPalette, avatarStyles, avatarSvg, type AvatarStyle } from "../../src/avatar"

const out = new URL("../../docs/evidence/LUS-133/", import.meta.url).pathname
const mark = readFileSync(new URL("../../public/brand/mark-ink.svg", import.meta.url), "utf8")
const addresses = [
  "US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx",
  "cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN",
  "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
  "H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS",
  "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs2gq9wR",
]
const names: Record<AvatarStyle, string> = {
  facets: "A. Facets（幾何学の面）",
  glow: "B. Glow（やわらかいグラデーション）",
  segments: "C. Segments（輪の区切り）",
}
const short = (a: string) => a.slice(0, 4) + "…" + a.slice(-4)
const logo = (size: number) =>
  `<span class="logo" style="width:${size}px;height:${size}px">${mark}</span>`
const avatar = (address: string, style: AvatarStyle, size: number) =>
  `<span class="av" style="width:${size}px;height:${size}px">${avatarSvg(address, style)}</span>`

function strip(style: AvatarStyle, size: number) {
  return `<div class="strip"><span class="size">${size}px</span>${logo(size)}<i></i>${addresses
    .map((a) => `<figure>${avatar(a, style, size)}<figcaption>${short(a)}</figcaption></figure>`)
    .join(
      "",
    )}<i></i><figure class="again">${avatar(addresses[0], style, size)}<figcaption>${short(addresses[0])}<br>2回目</figcaption></figure></div>`
}

const html = `<!doctype html><html lang="ja"><meta charset="utf-8"><style>
body{margin:0;padding:32px;background:#fff;color:#16140F;font:14px/1.5 -apple-system,"Hiragino Sans",sans-serif;width:1280px}
h1{font:400 26px/1.2 Georgia,serif;margin:0 0 4px}h2{font:600 16px/1.3 sans-serif;margin:28px 0 8px}
p{margin:0;color:#6E6A60}
.strip{display:flex;align-items:center;gap:18px;height:84px;padding:0 20px;background:#F6F4EE;border-bottom:1px solid #E3DFD4;margin-top:6px}
.strip.zoom{height:auto;padding:16px 20px;zoom:2}
.size{width:44px;font:500 12px/1 ui-monospace,monospace;color:#6E6A60}
.strip i{width:1px;align-self:stretch;margin:14px 0;background:#E3DFD4}
figure{margin:0;display:grid;justify-items:center;gap:4px}
figcaption{font:400 10px/1.2 ui-monospace,monospace;color:#6E6A60;text-align:center}
.again figcaption{color:#A8823A}
.logo{display:block}.logo svg{display:block;width:100%;height:100%}
.av{display:block;border-radius:9999px;overflow:hidden;box-shadow:0 0 0 1px #E3DFD4;background:#fff}.av svg{display:block;width:100%;height:100%}
.palette{display:flex;gap:10px;margin-top:8px}.palette div{display:grid;gap:4px;font:400 11px/1.2 ui-monospace,monospace;color:#6E6A60}
.palette b{display:block;width:72px;height:28px;border-radius:6px;box-shadow:inset 0 0 0 1px #E3DFD4}
</style><body>
<h1>LUS-133 ユーザーアバター案</h1>
<p>各行の左端が Luster のロゴ（同じ寸法）、右端は 1 列目と同じアドレスを別に描いた 2 回目。背景はヘッダーと同じ neutral #F6F4EE と下罫線 outline。</p>
${avatarStyles
  .map(
    (s) =>
      `<h2>${names[s]}</h2>${strip(s, 24)}${strip(s, 32)}<div class="strip zoom">${strip(s, 32)
        .replace('<div class="strip">', "")
        .replace(/<\/div>$/, "")
        .replace('<span class="size">32px</span>', '<span class="size">32px ×2</span>')}</div>`,
  )
  .join("")}
<h2>パレット（墨 #16140F は使わない）</h2>
<div class="palette">${Object.entries(avatarPalette)
  .map(([k, v]) => `<div><b style="background:${v}"></b>${k}<br>${v}</div>`)
  .join("")}</div>
</body></html>`

for (const [name, engine] of [
  ["chromium", chromium],
  ["webkit", webkit],
] as const) {
  const browser = await engine.launch()
  const page = await browser.newPage({
    viewport: { width: 1344, height: 900 },
    deviceScaleFactor: 2,
  })
  await page.setContent(html)
  await page.screenshot({ path: `${out}avatar-sheet-${name}.png`, fullPage: true })
  await browser.close()
}
console.log("ok")
