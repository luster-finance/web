import { h } from "../../src/ui"

const minimumSamples = 45

function quantile(sorted: number[], fraction: number) {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))]
}

type BrowserHints = {
  platform?: string
  getHighEntropyValues(keys: string[]): Promise<{
    model?: string
    platformVersion?: string
    fullVersionList?: { brand: string; version: string }[]
  }>
}

function browserInfo() {
  const ua = navigator.userAgent
  const mobileApple = ua.match(/(?:iPhone|iPad|iPod).*?OS ([\d_]+)/)
  const android = ua.match(/Android ([\d.]+)/)
  const mac = ua.match(/Mac OS X ([\d_]+)/)
  const chrome = ua.match(/(?:Chrome|CriOS)\/([\d.]+)/)
  const safari = ua.includes("Safari/") ? ua.match(/Version\/([\d.]+)/) : null
  const os = mobileApple
    ? `iOS ${mobileApple[1].replaceAll("_", ".")}`
    : android
      ? `Android ${android[1]}`
      : mac
        ? `macOS ${mac[1].replaceAll("_", ".")}`
        : "未取得"
  return {
    model: "",
    browser: chrome ? `Chrome ${chrome[1]}` : safari ? `Safari ${safari[1]}` : "未取得",
    os,
  }
}

export function installPackMeasurement() {
  const find = () => {
    const dialog = document.querySelector<HTMLDialogElement>("dialog.pack-opening")
    const hit = dialog?.querySelector<HTMLElement>(".hit")
    if (!dialog || !hit) return
    observer.disconnect()
    attach(dialog, hit)
  }
  const observer = new MutationObserver(find)
  observer.observe(document.body, { childList: true })
  // The sample coin can arrive before this module has loaded.
  find()
  window.addEventListener("pagehide", () => observer.disconnect(), { once: true })
}

function attach(dialog: HTMLDialogElement, hit: HTMLElement) {
  const scope = new AbortController()
  const { signal } = scope
  const model = h("input", {
    type: "text",
    placeholder: "機種名（任意）",
    autocomplete: "off",
    ariaLabel: "機種名",
  })
  const count = h("p", { role: "status" }, "0 / 3 回")
  const device = h("p")
  const info = browserInfo()
  const navigatorWithHints = navigator as Navigator & { userAgentData?: BrowserHints }
  const report = h("textarea", { rows: 9, readOnly: true, hidden: true, ariaLabel: "計測結果" })
  const copy = h(
    "button",
    { type: "button", className: "btn btn-secondary small", hidden: true },
    "コピー",
  )
  const panel = h(
    "section",
    { className: "pack-measure-panel", ariaLabel: "スワイプのフレーム計測" },
    h(
      "p",
      {},
      "封を右へ約1秒かけて引き、離してください。最後まで引いても大丈夫です。3回繰り返します。",
    ),
    count,
    device,
    model,
    copy,
    report,
  )
  dialog.append(panel)
  function displayDevice() {
    device.textContent = `機種: ${model.value.trim() || info.model || "機種未取得"} ｜ ${info.browser} ｜ ${info.os}`
  }
  displayDevice()
  const hints = navigatorWithHints.userAgentData
  void hints
    ?.getHighEntropyValues(["model", "fullVersionList", "platformVersion"])
    .then((value) => {
      if (signal.aborted) return
      const chrome =
        value.fullVersionList?.find(({ brand }) => brand === "Google Chrome") ??
        value.fullVersionList?.find(({ brand }) => brand === "Chromium")
      if (chrome) info.browser = `${chrome.brand} ${chrome.version}`
      if (hints.platform && value.platformVersion)
        info.os = `${hints.platform} ${value.platformVersion}`
      if (value.model) info.model = value.model
      displayDevice()
      if (runs === 3) render()
    })
    .catch(() => {})
  const samples: number[] = []
  let current: number[] = []
  let pointer: { id: number; x: number; moved: boolean } | undefined
  let frame = 0
  let previous: number | undefined
  let runs = 0

  function stop(keep: boolean) {
    cancelAnimationFrame(frame)
    pointer = undefined
    previous = undefined
    if (keep && current.length) {
      samples.push(...current)
      runs++
      count.textContent = `${String(runs)} / 3 回`
      if (runs === 3) {
        render()
        report.hidden = copy.hidden = false
      }
    } else if (keep) count.textContent = `${String(runs)} / 3 回（ゆっくり引いてください）`
    current = []
  }
  function step(now: number) {
    if (document.hidden || dialog.dataset.phase !== "drag" || !dialog.open) {
      stop(false)
      return
    }
    if (previous !== undefined) current.push(now - previous)
    previous = now
    frame = requestAnimationFrame(step)
  }
  function render() {
    const sorted = [...samples].sort((a, b) => a - b)
    const baseline = quantile(sorted, 0.2)
    const dropped = sorted.reduce(
      (total, gap) => total + Math.max(0, Math.round(gap / baseline) - 1),
      0,
    )
    const ms = (n: number) => `${n.toFixed(2)} ms`
    report.value = [
      "LUS-113｜端末で計測（スワイプ中のみ）",
      `機種: ${model.value.trim() || info.model || "機種未取得"}`,
      `ブラウザ: ${info.browser}`,
      `OS: ${info.os}`,
      `サンプル数: ${String(sorted.length)}${sorted.length < minimumSamples ? "（少数サンプル）" : ""}`,
      `p50 / p95 / 最大: ${ms(quantile(sorted, 0.5))} / ${ms(quantile(sorted, 0.95))} / ${ms(sorted.at(-1)!)}`,
      `基準: ${ms(baseline)}（rAF 間隔の p20、約 ${(1000 / baseline).toFixed(1)} Hz）`,
      `欠落フレーム: 推定 ${String(dropped)}、50 ms 以上: ${String(sorted.filter((gap) => gap >= 50).length)}`,
    ].join("\n")
  }

  hit.addEventListener(
    "pointerdown",
    (event) => {
      if (
        document.hidden ||
        dialog.dataset.phase !== "drag" ||
        runs === 3 ||
        pointer ||
        !event.isPrimary ||
        event.button !== 0
      )
        return
      pointer = { id: event.pointerId, x: event.clientX, moved: false }
      current = []
      previous = undefined
      frame = requestAnimationFrame(step)
    },
    { signal },
  )
  hit.addEventListener(
    "pointermove",
    (event) => {
      if (pointer?.id === event.pointerId && event.clientX - pointer.x >= 8) pointer.moved = true
    },
    { signal },
  )
  hit.addEventListener(
    "pointerup",
    (event) => {
      if (pointer?.id === event.pointerId) stop(pointer.moved)
    },
    { capture: true, signal },
  )
  for (const type of ["pointercancel", "lostpointercapture"] as const)
    hit.addEventListener(
      type,
      (event) => {
        if (pointer?.id === event.pointerId) stop(false)
      },
      { signal },
    )
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) stop(false)
    },
    { signal },
  )
  window.addEventListener(
    "pagehide",
    () => {
      stop(false)
      scope.abort()
    },
    { signal, once: true },
  )
  dialog.addEventListener(
    "close",
    () => {
      stop(false)
      scope.abort()
    },
    { signal, once: true },
  )
  model.addEventListener(
    "input",
    () => {
      displayDevice()
      if (runs === 3) render()
    },
    { signal },
  )
  copy.addEventListener(
    "click",
    async () => {
      report.focus({ preventScroll: true })
      report.select()
      try {
        await navigator.clipboard.writeText(report.value)
        copy.textContent = "コピーしました"
      } catch {
        copy.textContent = "選択済み。コピーまたは撮影してください"
      }
    },
    { signal },
  )
}
