// Records every frame from an action until its motion is over: the visible page, the body's opacity and offset,
// the View Transition snapshot and the header and tab boxes. Shared by route-motion.spec.ts and capture-motion.ts.
import type { Page } from "@playwright/test"

export type Frame = {
  t: number
  heads: string[]
  opening: boolean
  opacity: number
  transform: string
  // While a transition shows its snapshots the page itself is hidden behind them.
  snapshot: {
    opacity: number
    transform: string
    menu: { old: number; next: number; oldBlur: string; nextBlur: string } | null
    old: boolean
    // What the transition shows of the header and the tabs: each group's position and its images' opacity.
    chrome: string[]
  } | null
  header: number[]
  tabs: number[]
  drawBar: number[]
  chrome: number
  photo: number | null
  // The body's own CSS animation as computed: name, duration and timing function.
  animation: string
  // How far the body's running fade is, in ms, or null when none runs.
  fadeTime: number | null
}
// A fade's start: its name, the page clock and the animation's id, or null when it was already gone.
export type Start = { name: string; at: number; id: number | null }
export type Recorder = {
  motion: {
    commits: number
    frames: Frame[]
    transitions: number
    menuEffects: { pseudo: string; delay: number; opacity: string[]; blur: string[] }[]
    durations: number[]
    // The keyframes of the new body's snapshot, read when the transition starts.
    keyframes: { offset: number | null; opacity?: string; transform?: string }[][]
    fades: number[]
    // Every fade the body started, painted or not.
    starts: Start[]
    // A stable id for an animation, shared with the test's own page scripts.
    idOf: (animation: Animation) => number
    ready: boolean
    busy: boolean
    arm: () => void
    stop: () => Frame[]
  }
}

export function installRecorder() {
  const ids = new Map<Animation, number>()
  const motion: Recorder["motion"] = {
    commits: 0,
    frames: [],
    transitions: 0,
    durations: [],
    menuEffects: [],
    keyframes: [],
    fades: [],
    starts: [],
    idOf: (animation) => {
      if (!ids.has(animation)) ids.set(animation, ids.size + 1)
      return ids.get(animation)!
    },
    ready: false,
    busy: false,
    arm: () => {
      motion.commits = 0
      motion.frames = []
      motion.transitions = 0
      motion.durations = []
      motion.menuEffects = []
      motion.keyframes = []
      motion.fades = []
      motion.starts = []
      seen.clear()
      at = performance.now()
    },
    stop: () => {
      at = null
      return motion.frames
    },
  }
  Object.assign(window, { motion })
  let at: number | null = null
  let shown: ViewTransition | null = null
  const seen = new Set<Animation>()
  document.addEventListener("luster-route", () => {
    if (at !== null) motion.commits++
  })
  const count = (content: Element) => {
    if (at === null) return
    for (const animation of content.getAnimations())
      if (
        animation instanceof CSSAnimation &&
        /^route-enter-[ab]$/.test(animation.animationName) &&
        !seen.has(animation)
      ) {
        seen.add(animation)
        const duration = Number(animation.effect?.getTiming().duration)
        motion.fades.push(duration)
      }
  }
  const start = document.startViewTransition?.bind(document)
  if (start)
    document.startViewTransition = ((update: never) => {
      motion.transitions++
      motion.busy = true
      const transition = start(update)
      void transition.ready.then(
        () => {
          shown = transition
          motion.ready = true
          for (const animation of document.getAnimations()) {
            // WebKit retains finished, filled pseudo animations from an earlier coin transition.
            if (animation.playState === "finished") continue
            const effect = animation.effect
            if (
              effect instanceof KeyframeEffect &&
              (effect.pseudoElement?.includes("route-content") ||
                /::view-transition-(old\(menu-outgoing\)|new\(menu-incoming\))/.test(
                  effect.pseudoElement ?? "",
                ))
            ) {
              motion.durations.push(Number(effect.getTiming().duration))
              if (effect.pseudoElement?.includes("menu-")) {
                const keys = effect.getKeyframes()
                motion.menuEffects.push({
                  pseudo: effect.pseudoElement,
                  delay: Number(effect.getTiming().delay),
                  opacity: keys.map((key) => String(key.opacity)),
                  blur: keys.map((key) => String(key.filter).replace("blur()", "blur(0px)")),
                })
              }
              motion.keyframes.push(
                effect.getKeyframes().map(({ offset, opacity, transform }) => ({
                  offset,
                  opacity: opacity as string | undefined,
                  transform: transform as string | undefined,
                })),
              )
            }
          }
          document.dispatchEvent(new Event("recorded-transition-ready"))
        },
        () => {},
      )
      const skip = transition.skipTransition.bind(transition)
      transition.skipTransition = () => {
        motion.ready = false
        skip()
      }
      void transition.finished.finally(() => {
        motion.ready = false
        if (shown === transition) shown = null
        motion.busy = false
      })
      return transition
    }) as typeof document.startViewTransition
  const box = (element: Element | null) => {
    if (!element) return []
    const { x, y, width, height } = element.getBoundingClientRect()
    return [x, y, width, height].map((value) => Math.round(value * 10) / 10)
  }
  const pseudo = (name: string) => getComputedStyle(document.documentElement, name)
  // Counted when each fade starts, so a runner that paints after it ended still records it.
  document.addEventListener("animationstart", (event) => {
    const content = document.getElementById("content")
    if (
      !content ||
      event.target !== content ||
      at === null ||
      !/^route-enter-[ab]$/.test(event.animationName)
    )
      return
    const animation = content
      .getAnimations()
      .find((running) => (running as CSSAnimation).animationName === event.animationName)
    motion.starts.push({
      name: event.animationName,
      at: performance.now(),
      id: animation ? motion.idOf(animation) : null,
    })
    if (animation) return count(content)
    // A runner that paints rarely can start and finish a 120 ms fade in one update, so the animation is gone
    // by now. Its computed duration still says what ran.
    const style = getComputedStyle(content)
    if (style.animationName === event.animationName)
      motion.fades.push(Math.round(Number.parseFloat(style.animationDuration) * 1000))
  })
  const frame = () => {
    requestAnimationFrame(frame)
    if (at === null) return
    const content = document.getElementById("content")!
    count(content)
    const style = getComputedStyle(content)
    const photo = content.querySelector("#coin-page .coin-photo img")
    let chrome = 1
    for (
      let node: Element | null = document.querySelector(".site-header");
      node;
      node = node.parentElement
    )
      chrome *= Number(getComputedStyle(node).opacity)
    motion.frames.push({
      t: Math.round(performance.now() - at),
      heads: [...content.querySelectorAll("h1")]
        .filter((head) => head.checkVisibility())
        .map((head) => head.textContent ?? ""),
      opening: !!content.querySelector("[data-route-skeleton]"),
      opacity: Number(style.opacity),
      transform: style.transform,
      snapshot: shown && {
        menu:
          document.documentElement.dataset.routeMotion === "menu"
            ? {
                old: Number(pseudo("::view-transition-old(menu-outgoing)").opacity),
                next: Number(pseudo("::view-transition-new(menu-incoming)").opacity),
                oldBlur: pseudo("::view-transition-old(menu-outgoing)").filter,
                nextBlur: pseudo("::view-transition-new(menu-incoming)").filter,
              }
            : null,
        opacity: Number(pseudo("::view-transition-new(route-content)").opacity),
        transform: pseudo("::view-transition-new(route-content)").transform,
        old: pseudo("::view-transition-old(route-content)").display !== "none",
        chrome: ["site-header", "bottom-tabs"].flatMap((name) => {
          const group = pseudo(`::view-transition-group(${name})`)
          const shown = (part: "old" | "new") => {
            const style = pseudo(`::view-transition-${part}(${name})`)
            return style.display === "none"
              ? "hidden"
              : `${part} ${style.opacity} ${style.transform}`
          }
          return [`${name} ${group.transform}`, shown("old"), shown("new")]
        }),
      },
      header: box(document.querySelector(".site-header .bar")),
      tabs: box(document.getElementById("main-navigation")),
      drawBar: box(document.querySelector("#draw-bar:not([hidden])")),
      chrome,
      photo: photo ? Number(getComputedStyle(photo).opacity) : null,
      fadeTime: (() => {
        const running = content.getAnimations().find(({ playState }) => playState === "running")
        return running ? Math.round(Number(running.currentTime)) : null
      })(),
      animation:
        style.animationName === "none"
          ? ""
          : `${style.animationName} ${style.animationDuration} ${style.animationTimingFunction}`,
    })
  }
  requestAnimationFrame(frame)
}

export async function record(page: Page, act: () => Promise<unknown>, settle?: number | "click") {
  await page.evaluate((onClick) => {
    const { motion } = window as unknown as Recorder
    if (onClick) document.addEventListener("click", motion.arm, { capture: true, once: true })
    else motion.arm()
  }, settle === "click")
  await act()
  if (typeof settle === "number") await page.waitForTimeout(settle)
  await page.waitForFunction(() => {
    const { motion } = window as unknown as Recorder
    const content = document.getElementById("content")
    return (
      motion.commits > 0 &&
      !motion.busy &&
      content &&
      !content.dataset.pending &&
      content.getAnimations().length === 0
    )
  })
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  )
  return page.evaluate(() => {
    const { motion } = window as unknown as Recorder
    return {
      frames: motion.stop(),
      transitions: motion.transitions,
      durations: motion.durations,
      menuEffects: motion.menuEffects,
      keyframes: motion.keyframes,
      fades: motion.fades,
      starts: motion.starts,
    }
  })
}
