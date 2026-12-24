import type { Locale } from "./preferences"

export const missingHeading = "Page not found"
export const missingDescription = "This page does not exist on the Luster Devnet demo."
export const missingAction = "Open the market"

export const errorMessages = {
  [missingHeading]: ["ページが見つかりません", "找不到页面", "페이지를 찾을 수 없습니다"],
  [missingDescription]: [
    "Luster Devnetのデモにこのページはありません。",
    "Luster Devnet 演示中没有此页面。",
    "Luster Devnet 데모에 이 페이지가 없습니다.",
  ],
  [missingAction]: ["マーケットを開く", "打开市场", "마켓 열기"],
  "This page couldn’t load": [
    "ページを読み込めませんでした",
    "页面加载失败",
    "페이지를 불러올 수 없습니다",
  ],
  "Reload to try again, or go back.": [
    "再読み込みするか、前のページに戻ってください。",
    "请重新加载，或返回上一页。",
    "새로고침하거나 이전 페이지로 돌아가세요.",
  ],
  "A server error occurred. Reload to try again.": [
    "サーバーでエラーが発生しました。再読み込みしてください。",
    "服务器出现错误，请重新加载。",
    "서버 오류가 발생했습니다. 새로고침하세요.",
  ],
  Reload: ["再読み込み", "重新加载", "새로고침"],
  Back: ["戻る", "返回", "뒤로"],
} satisfies Record<string, [string, string, string]>

export function errorMessage(source: keyof typeof errorMessages, locale: Locale) {
  if (locale === "en") return source
  return errorMessages[source][locale === "ja" ? 0 : locale === "zh-CN" ? 1 : 2]
}
