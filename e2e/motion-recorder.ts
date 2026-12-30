// Records every frame from an action until its motion is over: the visible page, the body's opacity and offset,
// the View Transition snapshot and the header and tab boxes. Shared by route-motion.spec.ts and capture-motion.ts.
import type { Page } from "@playwright/test"

// A card as a visitor sees it: its picture's opacity with every ancestor's, its box, and how much of its height shows
// between the header and the tabs with nothing over it (0 to 1).
export type Card = { opacity: number; box: number[]; inView: number }
export type Frame = {
  t: number
  mainOffsetX: number
  rootX: number
  overflowX: number
  heads: string[]
  headingTop: number | null
  opening: boolean
  filter: string
  opacity: number
  transform: string
  // While a transition shows its snapshots the page itself is hidden behind them.
  snapshot: {
    opacity: number
    transform: string
    old: boolean
    // What the transition shows of the header and the tabs: each group's position and its images' opacity.
    chrome: string[]
  } | null
  header: number[]
  tabs: number[]
  barOpacity: number
  drawBar: number[]
  chrome: number
  scrollY: number
  // Market's first visible card, and the card whose coin was opened (`motion.opened`).
  firstCard: Card | null
  openedCard: Card | null
  photo: number | null
  // A coin's link back to Market against the header's measured bottom, and whether a press reaches it from its top edge
  // to its bottom edge. A View Transition's snapshots take every press, so `pressable` is null while they show.
  backLink: { top: number; headerBottom: number; pressable: boolean | null } | null
  // The body's own CSS animation as computed: name, duration and timing function.
  animation: string
  // How far the body's running fade is, in ms, or null when none runs.
  fadeTime: number | null
  // The same time before rounding.
  fadeClock: number | null
}
// A fade's start: its name, the page clock and the animation's id, or null when it was gone before any frame.
export type Start = { name: string; at: number; id: number | null }
export type Recorder = {
  motion: {
    frames: Frame[]
    transitions: number
    durations: number[]
    // The keyframes of the new body's snapshot, read when the transition starts.
    keyframes: { offset: number | null; opacity?: string; transform?: string }[][]
    fades: number[]
    // Every fade the body started, painted or not.
    starts: Start[]
    // A stable id for an animation, shared with the test's own page scripts.
    idOf: (animation: Animation) => number
    // The href of the Market card to follow. Deep in Market the first card is off screen, so it cannot stand for it.
    opened: string | null
    cards: () => Pick<Frame, "firstCard" | "openedCard">
    markFrame?: (number: number) => void
    removeMarker?: () => void
    busy: boolean
    arm: () => void
    stop: () => Frame[]
  }
}

export function installRecorder() {
  const ids = new Map<Animation, number>()
  const motion: Recorder["motion"] = {
    frames: [],
    transitions: 0,
    durations: [],
    keyframes: [],
    fades: [],
    starts: [],
    idOf: (animation) => {
      if (!ids.has(animation)) ids.set(animation, ids.size + 1)
      return ids.get(animation)!
    },
    busy: false,
    opened: null,
    cards: () => {
      const { opened } = motion
      return {
        firstCard: cardState(".market-catalog li:not([hidden]) > .prize"),
        openedCard: opened ? cardState(`.market-catalog .prize[href="${opened}"]`) : null,
      }
    },
    arm: () => {
      motion.frames = []
      motion.transitions = 0
      motion.durations = []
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
  // The counted fades whose animationstart has come.
  const announced = new WeakSet<Animation>()
  const hooked = new WeakSet<Element>()
  const count = (content: Element) => {
    if (at === null) return
    for (const animation of content.getAnimations())
      if (!seen.has(animation)) {
        seen.add(animation)
        motion.fades.push(Number(animation.effect?.getTiming().duration))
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
          for (const animation of document.getAnimations()) {
            const effect = animation.effect
            if (
              effect instanceof KeyframeEffect &&
              effect.pseudoElement?.includes("route-content")
            ) {
              motion.durations.push(Number(effect.getTiming().duration))
              motion.keyframes.push(
                effect.getKeyframes().map(({ offset, opacity, transform }) => ({
                  offset,
                  opacity: opacity as string | undefined,
                  transform: transform as string | undefined,
                })),
              )
            }
          }
        },
        () => {},
      )
      void transition.finished.finally(() => {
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
  const effectiveOpacity = (element: Element) => {
    let opacity = 1
    for (let node: Element | null = element; node; node = node.parentElement)
      opacity *= Number(getComputedStyle(node).opacity)
    return opacity
  }
  const cardState = (selector: string): Card | null => {
    const card = document.querySelector(selector)
    if (!card) return null
    const { x, y, width, height } = card.getBoundingClientRect()
    const header = document.querySelector(".site-header")!.getBoundingClientRect()
    const tabs = document.getElementById("main-navigation")!.getBoundingClientRect()
    // The tabs sit at the bottom on a phone and inside the header on a wide window.
    const top = Math.max(y, header.bottom)
    const bottom = Math.min(y + height, tabs.top > header.bottom ? tabs.top : innerHeight)
    const uncovered =
      bottom > top &&
      document.elementFromPoint(x + width / 2, (top + bottom) / 2)?.closest(".prize") === card
    return {
      opacity: effectiveOpacity(card.querySelector("img") ?? card),
      box: box(card),
      inView: uncovered ? Math.round(((bottom - top) / height) * 1000) / 1000 : 0,
    }
  }
  const backLinkState = (): Frame["backLink"] => {
    const link = document.querySelector("#content .back-link")
    if (!link) return null
    const { x, y, width, height } = link.getBoundingClientRect()
    return {
      top: y,
      headerBottom: document.querySelector(".site-header")!.getBoundingClientRect().bottom,
      pressable: motion.busy
        ? null
        : [y + 1, y + height / 2, y + height - 1].every(
            (at) => document.elementFromPoint(x + width / 2, at)?.closest(".back-link") === link,
          ),
    }
  }
  const frame = () => {
    requestAnimationFrame(frame)
    if (at === null) return
    const content = document.getElementById("content")!
    if (!hooked.has(content)) {
      hooked.add(content)
      // Counted when each fade starts, so a runner that paints after it ended still records it.
      content.addEventListener("animationstart", (event) => {
        if (event.target !== content) return
        const named = (animation: Animation) =>
          (animation as CSSAnimation).animationName === event.animationName
        // The event can come after the fade has ended and left the list. A frame may have counted it before that.
        const animation =
          content.getAnimations().find(named) ??
          [...seen].find(
            (counted) =>
              named(counted) && counted.playState === "finished" && !announced.has(counted),
          )
        if (animation) announced.add(animation)
        if (at === null) return
        motion.starts.push({
          name: event.animationName,
          at: performance.now(),
          id: animation ? motion.idOf(animation) : null,
        })
        if (animation) return count(content)
        // A runner that paints rarely can start and finish a fade in one update, before any frame counts it. Its
        // computed duration still says what ran.
        const style = getComputedStyle(content)
        if (style.animationName === event.animationName)
          motion.fades.push(Math.round(Number.parseFloat(style.animationDuration) * 1000))
      })
    }
    count(content)
    // Sample the animation clock and both body styles together, before measuring layout.
    const running = content.getAnimations().find(({ playState }) => playState === "running")
    const fadeClock = running ? Number(running.currentTime) : null
    const fadeTime = fadeClock === null ? null : Math.round(fadeClock)
    const style = getComputedStyle(content)
    const opacity = Number(style.opacity)
    const filter = style.filter
    const photo = content.querySelector("#coin-page .coin-photo img")
    const main = content.getBoundingClientRect()
    const root = document.documentElement
    const heads = [...content.querySelectorAll("h1")].filter((head) => head.checkVisibility())
    motion.frames.push({
      t: Math.round(performance.now() - at),
      // Body layout excludes the reserved scrollbar gutter even when the page is too short to scroll.
      mainOffsetX: main.left - (document.body.clientWidth - main.width) / 2,
      rootX: root.getBoundingClientRect().x,
      overflowX: root.scrollWidth - root.clientWidth,
      heads: heads.map((head) => head.textContent ?? ""),
      headingTop: heads[0]?.getBoundingClientRect().top ?? null,
      opening: !!content.querySelector("[data-route-skeleton]"),
      opacity,
      transform: style.transform,
      snapshot: shown && {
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
      barOpacity: Number(getComputedStyle(document.querySelector(".draw-bar-motion")!).opacity),
      drawBar: box(document.querySelector("#draw-bar:not([hidden])")),
      chrome: effectiveOpacity(document.querySelector(".site-header")!),
      scrollY,
      ...motion.cards(),
      photo: photo ? Number(getComputedStyle(photo).opacity) : null,
      backLink: backLinkState(),
      fadeTime,
      fadeClock,
      filter,
      animation:
        style.animationName === "none"
          ? ""
          : `${style.animationName} ${style.animationDuration} ${style.animationTimingFunction}`,
    })
    motion.markFrame?.(motion.frames.length)
  }
  requestAnimationFrame(frame)
}

export async function record(page: Page, act: () => Promise<unknown>, settle = 600) {
  await page.evaluate(() => (window as unknown as Recorder).motion.arm())
  await act()
  await page.waitForTimeout(settle)
  await page.waitForFunction(() => !(window as unknown as Recorder).motion.busy)
  await page.waitForTimeout(100)
  // WebKit can go a second without painting, so the wait above can end on a fade's first frame. Record until no fade
  // runs, to show where the page came to rest. The recorder's own callback comes first in each frame.
  await page.evaluate(async () => {
    const until = performance.now() + 5_000
    const fading = () =>
      document
        .getElementById("content")!
        .getAnimations()
        .some(({ playState }) => playState === "running")
    do await new Promise(requestAnimationFrame)
    while (fading() && performance.now() < until)
  })
  return page.evaluate(() => {
    const { motion } = window as unknown as Recorder
    return {
      frames: motion.stop(),
      transitions: motion.transitions,
      durations: motion.durations,
      keyframes: motion.keyframes,
      fades: motion.fades,
      starts: motion.starts,
    }
  })
}
