import { setText } from "../../i18n/browser"
import { h } from "../../ui"
import type { PackCard, PackExit, PackResult, PackWait } from "../pack-reveal"
import type { Sheet } from "../sheet"
import type { PackSpeaker } from "./audio-context"
import {
  animate,
  autoTear,
  clamp,
  outBack,
  outCubic,
  particles,
  spring,
  tween,
  wait,
} from "./effects"
import { fanfares, type Fanfare } from "./fanfare"
import { revealStage } from "./reveal-stage"
import { packAudio } from "./tear-sound/pack-audio"

import "./opening.css"

type Phase =
  | "enter"
  | "idle"
  | "drag"
  | "returning"
  | "tear"
  | "open"
  | "core"
  | "wait"
  | "reveal"
  | "skip"
  | "handoff"
  | "error"

type PreparedPrize = {
  card: PackCard
  /** The coin to show, ready to paint. */
  art: () => Promise<HTMLImageElement | null>
  /** The picture of the result itself, once it can be painted. */
  decoded: Promise<HTMLImageElement | null>
  /** Whether the wait for the art is over, with it or without it. */
  settled: boolean
  tier: PackResult["tier"]
}

const div = (className: string, ...children: HTMLElement[]) => h("div", { className }, children)
const ornament = (className: string) => h("i", { className })
const opacity = (from: number, to: number) => [{ opacity: from }, { opacity: to }]
const translate = (x: number, y: number) => `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0)`
const sampled = (frame: (t: number) => Keyframe) =>
  Array.from({ length: 33 }, (_, i) => frame(i / 32))
const cubicOut = "cubic-bezier(.215,.61,.355,1)"
const cubicInOut = "cubic-bezier(.645,.045,.355,1)"
const artDeadlineMs = 4000
const packFlightEase = "cubic-bezier(.32,.72,0,1)"
const orbLowerEase = "cubic-bezier(.65,0,.35,1)"
const longWaitMs = 10_000
const orbRestScale = 0.5

export function playOpening(
  id: string,
  result: Promise<PackResult | null>,
  show: (card: PackCard) => Sheet | undefined,
  ownerSignal: AbortSignal,
  isCurrent: () => boolean,
  audioSpeaker: PackSpeaker,
  {
    origin,
    focusControl = (control) => control.focus({ preventScroll: true }),
    flyFromOrigin,
    fromLight,
    waiting: resume,
    onExit,
  }: {
    origin?: HTMLElement
    focusControl?: (control: HTMLElement) => void
    flyFromOrigin?: boolean
    fromLight?: boolean
    waiting?: PackWait
    onExit: (reason: PackExit, waiting?: PackWait) => void
  },
) {
  const canOpen =
    import.meta.env.MODE !== "design-review" ||
    new URLSearchParams(location.search).get("review") !== "pack-measure"
  const lifetime = new AbortController()
  const { signal } = lifetime
  let sequence = new AbortController()
  const complete = Promise.withResolvers<void>()
  const preference = matchMedia("(prefers-reduced-motion: reduce)")
  const touch = matchMedia("(pointer: coarse)").matches
  let phase: Phase = "enter"
  let advancing = false
  let torn = false
  // Once reduced motion applies to a tear, keep it through that opening.
  let reduceForOpening = false
  const reduceMotion = () => reduceForOpening || preference.matches
  const audio = packAudio(audioSpeaker, reduceMotion)

  const bg = div("bg")
  const light = revealStage(signal, () => ["enter", "idle"].includes(phase) && !reduceMotion())
  const ambient = div("amb")
  const pillar = div("pillar")
  const body = div("body pk")
  const fringe = div("bfringe")
  const restImage = div("rest-in pk")
  const rest = div("rest", restImage)
  const flapImage = div("flap-img pk")
  const flapFringe = div("ffringe")
  const flapInner = div("flap-in", flapFringe, flapImage)
  const front = div("face front", div("flap-wrap", flapInner))
  const back = div("face back pkmask")
  const flap = div("flap", back, front)
  const rim = div("rim", ornament("pk"))
  const leak = div("leak")
  const mouth = div("mouthline")
  const sheen = ornament("sheen")
  const spill = ornament("spill")
  const onPack = div("onpack pkmask", sheen, spill)
  const guide = div("guide", ornament("dash"), div("track", ornament("runner")))
  const tip = div("fglow")
  const sparkCanvas = h("canvas", { className: "sparks" })
  const hit = div("hit")
  const tilt = div(
    "tilt",
    rim,
    leak,
    mouth,
    body,
    fringe,
    rest,
    flap,
    onPack,
    guide,
    tip,
    sparkCanvas,
    hit,
  )
  const drop = div("drop", div("shadow"), div("float", div("sway", tilt)))
  const pack = h("button", {
    type: "button",
    className: "pack-control",
    ariaLabel: "Open the pack",
  })
  const scene = div("scene", drop)
  if (canOpen) scene.prepend(pack)
  const { orb, coin, swell } = light
  const motes = div("wait-motes")
  for (let i = 0; i < 12; i++) {
    const mote = ornament("wait-mote")
    mote.style.setProperty("--angle", `${i * 137.5}deg`)
    mote.style.setProperty("--delay", `${(-i * 700) / 12}ms`)
    motes.append(mote)
  }
  orb.append(motes)
  const flash = div("flash")
  light.stage.append(...light.back, ambient, pillar, scene, ...light.front)
  const hint = h("p", { className: "hint", ariaHidden: "true" }, "Swipe right to open")
  const waiting = h("p", { className: "wait", role: "status", ariaAtomic: "true" })
  const audioIcon = (className: string, path: string) => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
    svg.setAttribute("viewBox", "0 0 24 24")
    svg.setAttribute("aria-hidden", "true")
    svg.classList.add(className)
    const line = document.createElementNS(svg.namespaceURI, "path")
    line.setAttribute("d", path)
    svg.append(line)
    return svg
  }
  const speaker = "M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4z"
  const mute = h(
    "button",
    { type: "button", className: "pill ghost sound", ariaLabel: "Pack opening sound" },
    audioIcon("on", speaker + " M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"),
    audioIcon("off", speaker + " M16 9.5l5 5M21 9.5l-5 5"),
  )
  const skip = h(
    "button",
    { type: "button", className: "pill ghost pack-skip" },
    "Skip",
    audioIcon("chevron", "M6 6l6 6-6 6M13 6l6 6-6 6"),
  )
  const closeWait = h(
    "button",
    { type: "button", className: "pill ghost pack-skip", ariaLabel: "Close", hidden: true },
    audioIcon("close-icon", "M6 6l12 12M18 6L6 18"),
  )
  const dialog = h(
    "dialog",
    {
      className: "pack-opening",
      ariaLabel: "Open your pack",
      tabIndex: -1,
      dataset: {
        openingId: id,
        phase,
        rm: reduceMotion() ? "1" : "0",
        sway: touch ? "1" : "0",
      },
    },
    bg,
    light.stage,
    flash,
    canOpen && hint,
    waiting,
    mute,
    canOpen && skip,
    canOpen && closeWait,
  )
  for (const item of [bg, flash, drop, ambient, pillar, ...light.back, ...light.front])
    item.setAttribute("aria-hidden", "true")
  const sparks = particles(sparkCanvas, signal)

  let width = 0
  let tearY = 0
  // Read once per layout: at the tear a read would make the browser lay out the page several times in one frame.
  let pageHeight = 0
  let sceneTop = 0
  let coinTop = 0
  let orbSize = 0
  let jagged: { x: number; y: number }[] = []
  let progress = 0
  let flapAngle = 0
  let tooth = 0
  let nextVibration = 0.08
  let pointer:
    | {
        id: number
        x: number
        startX: number
        y: number
        current: number
        last: number
        time: number
        speed: number
        target: number
        moved: boolean
      }
    | undefined
  let frame = 0
  let previous = 0
  let flapSpeed = 0
  let rx = 0,
    ry = 0,
    tx = 0,
    ty = 0
  let orientation: { beta: number; gamma: number } | undefined
  let ready: PreparedPrize | undefined
  let dressed: HTMLImageElement | undefined
  /** Sets the reveal up for the page as it is now. There from the moment the coin's art is, until the reveal starts. */
  let arrange: (() => void) | undefined
  let outcome: "pending" | "confirmed" | "stopped" = "pending"
  let restorePackFocus = false
  let unread = false
  let longWait = false
  let waitingState: PackWait | undefined
  let tornAt: number | undefined
  let flight: string | undefined

  function setPhase(value: Phase) {
    phase = value
    if (value === "idle") reduceForOpening = false
    else if (value === "drag" || value === "tear" || value === "skip")
      reduceForOpening ||= preference.matches
    dialog.dataset.phase = value
    audio.still(value !== "drag")
    dialog.dataset.rm = reduceMotion() ? "1" : "0"
    const opening = canOpen && (value === "enter" || value === "idle")
    if (!opening && document.activeElement === pack) {
      restorePackFocus = value === "drag"
      dialog.focus({ preventScroll: true })
    }
    hint.hidden = pack.hidden = !opening
    guide.hidden = value === "wait" && reduceMotion()
    if (value === "idle" && restorePackFocus) {
      restorePackFocus = false
      if (document.activeElement === dialog) {
        pack.dataset.pointerFocus = ""
        pack.focus({ preventScroll: true })
      }
    }
    if (advancing || ["handoff", "error"].includes(value)) {
      if (document.activeElement === skip) dialog.focus({ preventScroll: true })
      skip.disabled = true
    }
    light.resume()
  }

  function waitControls(show: boolean) {
    const moveFocus = document.activeElement === (show ? skip : closeWait)
    longWait = show
    dialog.toggleAttribute("data-long-wait", show)
    if (show) setText(waiting, "You can close this and come back later.")
    else waiting.replaceChildren()
    closeWait.hidden = !show
    skip.hidden = show
    if (moveFocus) focusControl(show ? closeWait : skip)
  }

  function setAudio() {
    mute.setAttribute("aria-pressed", String(audio.enabled))
  }

  function showPack() {
    const gutter = innerWidth - document.documentElement.getBoundingClientRect().width
    document.body.style.setProperty("--pack-scrollbar-gutter", `${gutter}px`)
    dialog.showModal()
    if (origin) origin.dataset.packInOpening = ""
    const firstControl = fromLight ? skip : canOpen ? pack : dialog
    focusControl(firstControl)
  }

  function cleanup() {
    if (signal.aborted) return
    lifetime.abort()
    sequence.abort()
    cancelAnimationFrame(frame)
    audio.end()
    if (origin) delete origin.dataset.packInOpening
    dialog.close()
    document.body.style.removeProperty("--pack-scrollbar-gutter")
    dialog.remove()
    complete.resolve()
  }
  ownerSignal.addEventListener("abort", cleanup, { signal })
  const observer = new MutationObserver(() => {
    if (!dialog.isConnected) cleanup()
  })
  observer.observe(document.body, { childList: true })
  signal.addEventListener("abort", () => observer.disconnect(), { once: true })

  function layout() {
    const height = scene.offsetHeight
    width = scene.offsetWidth
    tearY = Math.round(height * 0.08)
    pageHeight = dialog.clientHeight
    sceneTop = scene.offsetTop
    coinTop = coin.offsetTop
    orbSize = orb.offsetWidth
    const amplitude = clamp(width * 0.011, 1.6, 4)
    dialog.style.setProperty("--ty", `${tearY.toFixed(0)}px`)
    dialog.style.setProperty(
      "--wait-top",
      `${(coinTop + orbSize * ((orbRestScale * 1.06) / 2) + 22).toFixed(1)}px`,
    )
    const point = (x: number, y: number) => `${x.toFixed(1)}px ${y.toFixed(1)}px`
    let seed = 113
    jagged = Array.from({ length: 39 }, (_, i) => {
      seed = (seed * 16807) % 2147483647
      const t = i / 38
      return {
        x: width * (t + 0.23 * t * (1 - t)),
        y: tearY + (i % 2 === 0 ? -1 : 1) * (0.24 + (seed / 2147483647) * 0.76) * amplitude,
      }
    })
    const edge = (offset: number) => jagged.map(({ x, y }) => point(x, y + offset))
    body.style.clipPath = `polygon(${edge(0).join(",")},${point(width, height)},${point(0, height)})`
    fringe.style.clipPath = `polygon(${edge(-1.3).join(",")},${edge(0.8).reverse().join(",")})`
    const strip = `polygon(0 0,${point(width, 0)},${edge(1).reverse().join(",")})`
    restImage.style.clipPath = flapImage.style.clipPath = back.style.clipPath = strip
    flapFringe.style.clipPath = `polygon(${edge(-0.5).join(",")},${edge(2.3).reverse().join(",")})`
    sparks.resize(width * 1.8, width * 1.6)
    light.field.resize({
      width: dialog.clientWidth,
      height: pageHeight,
      x: dialog.clientWidth / 2,
      y: coinTop,
      radius: coin.offsetWidth / 2,
    })
    paintTear()
    arrange?.()
    light.aim(orbTransform(coinTop, 1))
  }

  const orbCenter = () => sceneTop + tearY - clamp(pageHeight * 0.07, 40, 80)
  const orbTransform = (y: number, scale: number) =>
    `${translate(0, y - orbSize / 2)} scale(${scale.toFixed(3)})`

  function flightTransform() {
    const image = origin?.querySelector("img")
    if (!image) return
    const imageBox = image.getBoundingClientRect()
    const sourceWidth = (imageBox.width * 436) / 800
    const sourceHeight = (imageBox.height * 701) / 1067
    const x = imageBox.x + (imageBox.width - sourceWidth) / 2
    const y = imageBox.y + (imageBox.height * 175) / 1067
    const visibleWidth = Math.min(x + sourceWidth, innerWidth) - Math.max(x, 0)
    const visibleHeight = Math.min(y + sourceHeight, innerHeight) - Math.max(y, 0)
    if (Math.max(0, visibleWidth) * Math.max(0, visibleHeight) < (sourceWidth * sourceHeight) / 2)
      return
    const target = scene.getBoundingClientRect()
    return `${translate(x + (sourceWidth - target.width) / 2 - target.x, y + (sourceHeight - target.height) / 2 - target.y)} scale(${sourceWidth / target.width})`
  }

  function paintTear(flight = 0) {
    const reduced = reduceMotion()
    const hinge = progress * (width + 16)
    const uncut = Math.max(0, hinge - 16)
    const x = clamp(hinge - 8, 0, width)
    const peeled = progress > 0.001
    rest.style.transform = translate(uncut, 0)
    restImage.style.transform = translate(-uncut, 0)
    flapInner.style.transform = translate(width - hinge, 0)
    const fly = 1 - (1 - flight) ** 2
    const flip = Math.cos(flight * Math.PI * 1.7)
    flap.style.transform = `${translate(hinge + fly * width * 0.28, tearY - fly * width * 0.9)} rotate(${(flapAngle + flight * 150).toFixed(2)}deg) scaleY(${Math.max(0.05, Math.abs(flip)).toFixed(3)})`
    flap.style.opacity = String(peeled && !reduced ? 1 - clamp((flight - 0.55) / 0.45) : 0)
    front.style.opacity = flip >= 0 ? "1" : "0"
    back.style.opacity = flip < 0 ? "1" : "0"
    const light = reduced ? 0 : progress
    const mask = `scaleX(${Math.max(0.001, x / width).toFixed(3)})`
    for (const node of [leak, mouth, spill]) {
      node.style.transform = mask
      node.style.opacity = String(clamp(light * 1.5))
    }
    // Once the pack is open or skipped this light fades for good, and a new page size must not bring it back.
    if (!torn && !advancing) ambient.style.opacity = String(light * 0.8)
    tip.style.transform = translate(x, tearY)
    tip.style.opacity = String(!reduced && peeled && flight === 0 && progress < 1 ? 0.75 : 0)
    fringe.style.opacity = String(light)
    rim.style.opacity = String(0.8 * (1 - clamp(progress * 25)))
    guide.style.opacity = String(1 - clamp(progress * 10))
    sheen.style.opacity = String(1 - clamp(progress * 25))
  }

  function vibration(pattern: number | number[]) {
    if (!reduceMotion()) {
      try {
        navigator.vibrate?.(pattern)
      } catch {}
    }
  }

  function tear(next: number) {
    progress = clamp(next)
    audio.move(progress, performance.now())
    if (!reduceMotion()) {
      const x = progress * width
      let ticks = 0
      while (tooth < jagged.length && jagged[tooth].x < x) {
        tooth++
        ticks++
      }
      if (ticks) {
        sparks.emit(x + width * 0.4, tearY + width, Math.min(6, ticks * 2))
      }
      if (progress >= nextVibration) {
        vibration(4)
        nextVibration = progress + 0.08
      }
    }
    paintTear()
  }

  function animatePointer(now: number) {
    const dt = clamp((now - previous) / 1000, 0, 0.032)
    previous = now
    frame = 0
    if (reduceMotion()) {
      tilt.style.transform = ""
    } else {
      const follow = 1 - Math.exp(-dt / 0.11)
      rx += (tx - rx) * follow
      ry += (ty - ry) * follow
      tilt.style.transform = `perspective(900px) rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`
    }
    if (pointer && phase === "drag") {
      const target = 24 - 12 * pointer.target + clamp((pointer.y - pointer.current) * 0.16, 0, 14)
      flapSpeed += ((target - flapAngle) * 210 - flapSpeed * 15) * dt
      flapAngle += flapSpeed * dt
      tear(pointer.target)
      if (canOpen && progress >= 0.985) void commit(false)
    }
    if (pointer || (!reduceMotion() && Math.abs(tx - rx) + Math.abs(ty - ry) > 0.04))
      frame = requestAnimationFrame(animatePointer)
  }
  function kick() {
    if (frame) return
    previous = performance.now()
    frame = requestAnimationFrame(animatePointer)
  }

  function releasePointer() {
    if (!pointer) return
    const { id: pointerId } = pointer
    pointer = undefined
    if (hit.hasPointerCapture(pointerId)) hit.releasePointerCapture(pointerId)
  }
  function activate() {
    if (!reduceMotion()) audio.activate()
  }

  const moved = (x: number, y: number, event: PointerEvent) =>
    Math.abs(event.clientX - x) >= 8 || Math.abs(event.clientY - y) >= 8

  hit.addEventListener(
    "pointerdown",
    (event) => {
      if (
        pointer ||
        !event.isPrimary ||
        event.button !== 0 ||
        !["idle", "returning"].includes(phase)
      )
        return
      if (phase === "returning") {
        restart()
        audio.reseal(progress)
      }
      activate()
      const { clientX: x, clientY: y, pointerId } = event
      pointer = {
        id: pointerId,
        x: x - progress * width,
        startX: x,
        y,
        current: y,
        last: x,
        time: event.timeStamp,
        speed: 0,
        target: progress,
        moved: false,
      }
      tooth = Math.max(
        0,
        jagged.findIndex((point) => point.x >= progress * width),
      )
      nextVibration = progress + 0.08
      setPhase("drag")
      hit.setPointerCapture(pointerId)
      kick()
    },
    { signal },
  )
  hit.addEventListener(
    "pointermove",
    (event) => {
      if (!pointer || pointer.id !== event.pointerId) return
      const dt = Math.max(1, event.timeStamp - pointer.time)
      pointer.speed = (event.clientX - pointer.last) / dt
      pointer.last = event.clientX
      pointer.current = event.clientY
      pointer.time = event.timeStamp
      pointer.target = clamp((event.clientX - pointer.x) / width)
      pointer.moved ||= moved(pointer.startX, pointer.y, event)
    },
    { signal },
  )
  function release(event: PointerEvent) {
    if (!pointer || event.pointerId !== pointer.id) return
    const cancelled = event.type !== "pointerup"
    const next = cancelled ? progress : clamp((event.clientX - pointer.x) / width)
    const tap = !cancelled && !pointer.moved && !moved(pointer.startX, pointer.y, event)
    const flick =
      !cancelled && event.timeStamp - pointer.time <= 90 && pointer.speed > 1.2 && next >= 0.5
    releasePointer()
    if (outcome === "stopped") return void fail("failed")
    if (!cancelled) {
      activate()
      tear(next)
    }
    if (canOpen && (tap || (!cancelled && (next >= 0.85 || flick)))) void commit(tap)
    else void resetTear()
  }
  for (const event of ["pointerup", "pointercancel", "lostpointercapture"] as const)
    hit.addEventListener(event, release, { signal })

  document.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType !== "mouse" || reduceMotion() || phase !== "idle") return
      ty = clamp((event.clientX / dialog.clientWidth - 0.5) * 12, -6, 6)
      tx = clamp((0.5 - event.clientY / dialog.clientHeight) * 12, -6, 6)
      kick()
    },
    { signal },
  )
  window.addEventListener(
    "deviceorientation",
    ({ beta, gamma }) => {
      if (!touch || reduceMotion() || beta == null || gamma == null || phase !== "idle") return
      orientation ??= { beta, gamma }
      dialog.dataset.sway = "0"
      tx = clamp((beta - orientation.beta) * 0.32, -6, 6)
      ty = clamp((gamma - orientation.gamma) * 0.32, -6, 6)
      kick()
    },
    { signal },
  )

  const restart = () => {
    sequence.abort()
    sequence = new AbortController()
    return sequence.signal
  }
  async function resetTear() {
    setPhase("returning")
    void audio.hush()
    audio.reseal()
    const stage = restart()
    const from = progress
    await tween(
      320,
      (t) => {
        progress = t === 1 || reduceMotion() ? 0 : from * Math.exp(-14 * t) * (1 + 14 * t)
        flapAngle *= 1 - t
        paintTear()
      },
      stage,
    )
    if (!stage.aborted) setPhase("idle")
  }
  async function enter() {
    const stage = sequence.signal
    const reduced = reduceMotion()
    void animate(
      bg,
      opacity(0, 1),
      {
        duration: reduced ? 220 : origin ? 280 : 200,
        easing: getComputedStyle(document.documentElement).getPropertyValue("--ease-out").trim(),
      },
      stage,
    )
    if (fromLight) {
      torn = true
      if (reduced || resume?.skipped) {
        drop.style.opacity = reduced ? "1" : "0"
        return advance()
      }
      drop.style.opacity = "0"
      orb.style.opacity = "1"
      orb.style.transform = orbTransform(coinTop, 1)
      swell.style.transform = `scale(${orbRestScale})`
      setPhase("core")
      return reveal(stage, Promise.resolve(), resume?.since ?? performance.now())
    }
    if (reduced) await animate(drop, opacity(0, 1), { duration: 220 }, stage)
    else if (flight) {
      dialog.dataset.packFlight = ""
      drop.style.opacity = "1"
      for (const control of [mute, skip])
        void animate(control, opacity(0, 1), { delay: 200, duration: 160, fill: "both" }, stage)
      await animate(
        drop,
        [{ transform: flight }, { transform: "none" }],
        { duration: 480, easing: packFlightEase, fill: "both" },
        stage,
      )
    } else {
      void animate(drop, opacity(0, 1), { delay: 80, duration: 160 }, stage)
      await animate(
        drop,
        sampled((t) => {
          const s = t === 1 ? 1 : spring(t)
          return {
            transform: `${translate(0, -64 * (1 - s))} rotate(${(-6 * (1 - s)).toFixed(2)}deg) scale(${(0.92 + 0.08 * s).toFixed(3)})`,
          }
        }),
        { delay: 80, duration: 520 },
        stage,
      )
    }
    if (!stage.aborted) setPhase("idle")
  }
  async function commit(auto: boolean) {
    if (!canOpen) return
    if (phase === "enter" && flight) return
    if (!["enter", "idle", "drag", "returning"].includes(phase) || outcome === "stopped") return
    // Without motion and light, opening is what Skip shows: the pack fades where it is, then the coin appears.
    if (reduceMotion()) return advance()
    if (phase === "returning") audio.reseal(progress)
    releasePointer()
    const stage = restart()
    setPhase("tear")
    const from = progress
    await tween(
      auto ? 700 : Math.max(90, (1 - from) * 240),
      (t) => {
        const p = auto ? autoTear(t) : outCubic(t)
        flapAngle = 24 - 12 * progress
        tear(from + (1 - from) * p)
      },
      stage,
    )
    if (stage.aborted) return

    torn = true
    tornAt = performance.now()
    swell.style.transform = `scale(${orbRestScale})`
    setPhase("open")
    vibration(14)
    void animate(
      flash,
      [{ opacity: 0 }, { opacity: 0.85, offset: 0.25 }, { opacity: 0 }],
      { duration: 120 },
      stage,
    )
    void animate(
      pillar,
      sampled((t) => ({
        opacity: t === 0 ? 0 : 1,
        transform: `scaleY(${(1 - 2 ** (-10 * t)).toFixed(3)})`,
      })),
      { duration: 240 },
      stage,
    )
    // The strip flies off while the light already rises and the pack falls away behind it.
    void tween(500, paintTear, stage)
    void animate(
      drop,
      sampled((t) => ({
        opacity: 1 - t ** 2,
        transform: translate(0, t ** 3 * pageHeight * 0.42),
      })),
      { delay: 220, duration: 520 },
      stage,
    )
    const mouthY = sceneTop + tearY + 6
    const rise = animate(
      orb,
      sampled((t) => ({
        opacity: Math.min(1, t * 3),
        transform: orbTransform(
          mouthY + (orbCenter() - mouthY) * outCubic(t),
          0.22 + 0.78 * outBack(t),
        ),
      })),
      { duration: 320 },
      stage,
    )
    void wait(260, stage).then(() => {
      if (stage.aborted) return
      if (phase === "open") setPhase("core")
      // The beam is gone before the falling pack leaves its foot in the air.
      void animate(ambient, opacity(1, 0), { duration: 420 }, stage)
      void animate(pillar, opacity(1, 0), { duration: 200 }, stage)
    })
    await reveal(stage, rise, tornAt)
  }

  /** Where the light goes, and how large it is as it starts. */
  const lightPath = (size: number, from = orbTransform(orbCenter(), 1)) => ({
    from,
    to: orbTransform(coinTop, 1),
    size,
  })

  /** Puts the coin, its name and the colours of its tier in place. None of it shows yet. */
  function dress({ tier }: PreparedPrize, image: HTMLImageElement) {
    if (dressed) return dressed
    if (tier) dialog.dataset.tier = tier
    light.label(tier)
    return (dressed = light.place(image))
  }

  async function reveal(stage: AbortSignal, rise: Promise<void>, tornAt: number) {
    // The show starts only when the result and its art are both here. Until then the light waits.
    const art = prepared.then(() => ready?.art() ?? null)
    let image = await Promise.race([art, rise.then(() => undefined)])
    if (stage.aborted) return
    const waited = image === undefined
    let from = orbTransform(orbCenter(), 1)
    let size = orbRestScale
    if (waited || fromLight) {
      const stopWaiting = startWaiting(stage, tornAt, false)
      image = await art
      if (stage.aborted) return
      const position = stopWaiting()
      from = position.from
      size = position.size
      setPhase("core")
    }
    const prize = ready
    if (!prize || stage.aborted) return
    if (!image) return handoff(prize, null, stage)
    // Reduced motion was chosen during the wait: no show, but the coin still comes before its result.
    if (reduceMotion()) return advance()

    // Nothing after this waits for anything: the picture and the sound follow the same table from the same moment. With
    // the coin at hand that moment is the tear itself.
    const tier = prize.tier ?? "common"
    const { hits, end, vibration: pattern }: Fanfare = fanfares[tier]
    const now = performance.now()
    const origin = now - tornAt < 50 ? tornAt : now
    arrange = undefined
    const source = dress(prize, image)
    audio.reveal(origin)
    light.play(tier, origin, lightPath(size, from), stage)
    for (const hit of hits) {
      await wait(origin + hit - performance.now(), stage)
      if (stage.aborted) return
      if (phase !== "reveal") setPhase("reveal")
      vibration([...pattern])
    }
    await wait(origin + end - performance.now(), stage)
    if (!stage.aborted) await handoff(prize, source, stage)
  }

  function startWaiting(stage: AbortSignal, since: number, keepPack: boolean, skipped = false) {
    waitingState = { since, skipped }
    setPhase("wait")
    const scope = new AbortController()
    const until = AbortSignal.any([scope.signal, stage])
    const reduced = reduceMotion()
    let pulse: Animation | undefined
    if (keepPack) {
      pulse = scene.animate([{ opacity: 1 }, { opacity: 0.72 }, { opacity: 1 }], {
        duration: 2400,
        iterations: Infinity,
        easing: "ease-in-out",
      })
    } else if (!reduced) {
      orb.style.opacity = "1"
      if (!orb.style.transform) orb.style.transform = orbTransform(orbCenter(), 1)
      pulse = swell.animate(
        [1, 1.06, 1].map((scale) => ({ transform: `scale(${orbRestScale * scale})` })),
        { duration: 2400, iterations: Infinity, easing: "ease-in-out" },
      )
      void wait(Math.max(0, since + 740 - performance.now()), until).then(() => {
        if (until.aborted || fromLight) return
        return animate(
          orb,
          [{ transform: getComputedStyle(orb).transform }, { transform: orbTransform(coinTop, 1) }],
          { duration: 900, easing: orbLowerEase },
          until,
        )
      })
    }
    until.addEventListener("abort", () => pulse?.cancel(), { once: true })
    void wait(Math.max(0, since + longWaitMs - performance.now()), until).then(() => {
      if (until.aborted) return
      if (unread && !ready) return fail("unread")
      if (keepPack) {
        pulse?.cancel()
        scene.style.opacity = "0.85"
      } else if (pulse) {
        const currentTime = pulse.currentTime
        pulse.effect?.updateTiming({ duration: 4000 })
        if (typeof currentTime === "number")
          pulse.currentTime = (currentTime % 2400) * (4000 / 2400)
      }
      waitControls(true)
    })
    return () => {
      const from = getComputedStyle(orb).transform
      const scale = getComputedStyle(swell).transform
      const size = scale === "none" ? 1 : new DOMMatrix(scale).a
      if (!reduced) {
        orb.style.transform = from
        swell.style.transform = `scale(${size})`
      }
      if (keepPack) scene.style.opacity = getComputedStyle(scene).opacity
      scope.abort()
      if (longWait)
        void Promise.all(
          [waiting, closeWait].map((node) =>
            animate(node, opacity(1, 0), { duration: 120 }, stage),
          ),
        ).then(() => {
          if (!stage.aborted) waitControls(false)
        })
      return { from, size }
    }
  }

  async function handoff(
    prize: PreparedPrize,
    source: HTMLImageElement | null,
    stage: AbortSignal,
  ) {
    if (stage.aborted) return
    const { card, decoded } = prize
    setPhase("handoff")
    audio.leave()
    const before = source?.getBoundingClientRect()
    const target = card.content.querySelector<HTMLImageElement>("img")
    const artSlot = target?.parentElement
    if (!source) target?.remove()
    const sheet = show(card)
    if (!sheet) return cleanup()
    const { body: content, dialog: resultDialog } = sheet
    const close = resultDialog.querySelector("button")
    const controls = resultDialog.querySelector<HTMLElement>(".sheet-actions")
    const cover = div("pack-result-handoff")
    resultDialog.append(cover)
    cover.inert = true
    const reduced = reduceMotion()
    resultDialog.dataset.packHandoff = reduced ? "fade" : "move"
    content.inert = true
    if (controls) controls.inert = true
    if (close) close.disabled = true
    resultDialog.tabIndex = -1
    resultDialog.focus({ preventScroll: true })
    const handoffInput = new AbortController()
    document.addEventListener(
      "keydown",
      (event) => {
        if (
          event.composedPath().includes(resultDialog) &&
          ["Escape", "Enter", " "].includes(event.key)
        ) {
          event.preventDefault()
          event.stopImmediatePropagation()
        }
      },
      { capture: true, signal: handoffInput.signal },
    )
    document.addEventListener(
      "click",
      (event) => {
        if (event.target !== resultDialog) return
        event.preventDefault()
        event.stopImmediatePropagation()
      },
      { capture: true, signal: handoffInput.signal },
    )
    resultDialog.addEventListener("close", () => handoffInput.abort(), { once: true })
    dialog.close()
    if (source && before && target) {
      const after = target.getBoundingClientRect()
      const { x, y, width, height } = reduced ? before : after
      Object.assign(source.style, {
        left: `${x}px`,
        top: `${y}px`,
        width: `${width}px`,
        height: `${height}px`,
      })
      // The picture on the screen goes on itself: a new copy has nothing to paint until it is loaded and decoded.
      cover.append(source)
      if (!reduced)
        void animate(
          source,
          [
            {
              transform: `${translate(before.x - after.x, before.y - after.y)} scale(${(before.width / after.width).toFixed(3)})`,
            },
            { transform: "none" },
          ],
          { duration: 400, easing: cubicInOut },
          stage,
        )
    }
    if (reduced)
      // The last picture stays over the finished result and fades, so one coin shows until the other does.
      await animate(
        cover,
        opacity(1, 0).map((frame) => ({ ...frame, backgroundColor: "#16140f" })),
        { duration: 300, easing: cubicInOut },
        stage,
      )
    else {
      void animate(
        cover,
        [{ backgroundColor: "#16140f" }, { backgroundColor: "transparent" }],
        { duration: 400, easing: cubicInOut },
        stage,
      )
      await animate(content, opacity(0, 1), { delay: 140, duration: 320, easing: cubicOut }, stage)
    }
    // Restore the real image and controls together after the flying image reaches its layout box.
    handoffInput.abort()
    delete resultDialog.dataset.packHandoff
    cover.remove()
    content.inert = false
    if (controls) controls.inert = false
    if (close) close.disabled = false
    if (sheet.isOpen && !ownerSignal.aborted) card.title?.focus({ preventScroll: true })
    if (!source && target && artSlot) {
      void decoded.then((image) => {
        if (
          image !== target ||
          ownerSignal.aborted ||
          !isCurrent() ||
          !sheet.isOpen ||
          !content.contains(card.content)
        )
          return
        artSlot.append(image)
        void animate(image, opacity(0, 1), { duration: 200 }, ownerSignal)
      })
    }
    cleanup()
  }

  async function advance() {
    if (!canOpen) return cleanup()
    if (advancing || ["handoff", "error"].includes(phase)) return
    // A failure waits for the finger to let go of the pack. This ends the hold, for one that is here or still comes.
    releasePointer()
    if (press) press.down = false
    if (outcome === "stopped") return fail("failed")
    advancing = true
    torn ||= !reduceMotion()
    const landed = phase === "reveal"
    const stage = restart()
    setPhase("skip")
    if (!landed) delete dialog.dataset.tier
    arrange = undefined
    light.discard()
    sparks.clear()
    audio.end()
    light.stage.style.transform = "none"
    async function fade(node: HTMLElement) {
      await animate(
        node,
        opacity(Number(getComputedStyle(node).opacity), 0),
        { duration: 180 },
        stage,
      )
    }
    const source = light.spin.querySelector("img")
    if (landed && ready && source) {
      // The coin is already there, so it leaves for the result from where it is.
      coin.style.opacity = "1"
      light.spin.style.transform = "none"
      await Promise.all([...light.back, light.name].map(fade))
      return handoff(ready, source, stage)
    }
    // Without motion the pack itself waits, for the result and for its art alike.
    const keepPack = reduceMotion() && !ready?.settled
    const exit = Promise.all(
      [...(keepPack ? [] : [scene]), flash, ambient, pillar, ...light.back, ...light.front].map(
        fade,
      ),
    )
    const indicator = new AbortController()
    const pending = AbortSignal.any([stage, indicator.signal])
    const since = waitingState?.since ?? tornAt ?? resume?.since ?? performance.now()
    let stopWaiting: ReturnType<typeof startWaiting> | undefined
    void wait(keepPack || fromLight ? 0 : 350, pending).then(() => {
      if (pending.aborted) return
      // The outgoing fade may still be running when the waiting light takes over. At its end it would write its dark.
      for (const animation of orb.getAnimations()) animation.cancel()
      orb.style.transform = orbTransform(coinTop, 1)
      light.calm()
      swell.style.transform = `scale(${orbRestScale})`
      const reduced = reduceMotion()
      orb.style.opacity = reduced ? "0" : "1"
      stopWaiting = startWaiting(stage, since, keepPack, true)
      if (reduced && !keepPack) {
        waitControls(true)
        if (unread && !ready) void fail("unread")
      }
    })
    await prepared
    const prize = ready
    const image = await prize?.art()
    indicator.abort()
    await exit
    light.field.clear()
    if (!prize || stage.aborted) return
    stopWaiting?.()
    if (keepPack) await fade(scene)
    else if (stopWaiting) await fade(orb)
    if (stage.aborted) return
    setPhase("skip")
    let placed: HTMLImageElement | null = null
    if (image) {
      placed = light.place(image)
      light.spin.style.transform = coin.style.transform = "none"
      await animate(coin, opacity(0, 1), { duration: reduceMotion() ? 350 : 160 }, stage)
    }
    await handoff(prize, placed, stage)
  }

  async function fail(reason: PackExit) {
    if (signal.aborted || phase === "error") return
    if (reason === "failed" && (pointer || press?.down)) return
    const lightTransform = getComputedStyle(orb).transform
    const lightOpacity = Number(getComputedStyle(orb).opacity)
    const lightScale = getComputedStyle(swell).transform
    const packTransform = getComputedStyle(drop).transform
    const target = reason === "failed" && !torn && !reduceMotion() && flightTransform()
    const exitOpacity = (target ? [bg, mute, closeWait.hidden ? skip : closeWait] : []).map(
      (control) => [control, Number(getComputedStyle(control).opacity)] as const,
    )
    const stage = restart()
    light.discard()
    setPhase("error")
    releasePointer()
    audio.end()
    sparks.clear()
    if (target) {
      const timing = { duration: 360, easing: packFlightEase }
      for (const [control, from] of exitOpacity)
        void animate(control, opacity(from, 0), timing, stage)
      await animate(drop, [{ transform: packTransform }, { transform: target }], timing, stage)
    } else if (reason === "failed" && torn && !reduceMotion()) {
      swell.style.transform = lightScale
      const transform = lightTransform === "none" ? orbTransform(orbCenter(), 1) : lightTransform
      await animate(
        orb,
        [
          { opacity: lightOpacity, transform },
          { opacity: 0, transform: transform + " scale(.6)" },
        ],
        { duration: 240, fill: "both" },
        stage,
      )
      await animate(dialog, opacity(1, 0), { duration: 240 }, stage)
    } else {
      await animate(dialog, opacity(1, 0), { duration: reduceMotion() ? 220 : 240 }, stage)
    }
    if (stage.aborted) return
    onExit(reason, waitingState)
    cleanup()
  }

  const prepared = result.then((value) => {
    if (signal.aborted) return
    if (!value) {
      outcome = "stopped"
      void fail("failed")
      return
    }
    outcome = "confirmed"
    const card = value.renderCard()
    const image = card.content.querySelector<HTMLImageElement>("img")
    let decodedArt: HTMLImageElement | null = null
    // Without this a browser may paint the page first and the picture some frames later.
    if (image) image.decoding = "sync"
    // Asked for together, both come from one request. A copy made later can need its own.
    const copy = image?.cloneNode(false) as HTMLImageElement | undefined
    const first = image?.decode()
    const copied = copy?.decode()
    // After a failed preload, Chrome fails the first picture without a request, and the copy is what reads it. So the
    // picture of the result reads the address of the copy again, once. When the copy fails too, nothing is asked for.
    const loading = Promise.resolve(first).catch(async () => {
      await copied
      image!.src = copy!.src
      await image!.decode()
    })
    // The result shows its own picture even when the show has none.
    const decoded = loading.then(
      () => image,
      () => null,
    )
    const bothReady = Promise.all([loading, copied]).then(
      () => (decodedArt = copy ?? null),
      () => null,
    )
    const bounded = Promise.race([bothReady, wait(artDeadlineMs, signal).then(() => null)])
    // Art can finish while the user still has an intact pack on screen.
    ready = {
      card,
      art: () => bounded.then((value) => value ?? decodedArt),
      decoded,
      settled: false,
      tier: value.tier,
    }
    const prize = ready
    void bounded.then(() => (prize.settled = true))
    if (!reduceMotion() && !advancing && phase !== "error") {
      const tier = prize.tier ?? "common"
      light.prepare(tier)
      void prize.art().then((image) => {
        if (!image || torn || advancing || phase === "error" || signal.aborted) return
        arrange = () => light.arrange(tier, lightPath(orbRestScale), () => void dress(prize, image))
        arrange()
      })
    }
    audio.expect(value.tier ?? "common")
  })

  pack.addEventListener("blur", () => delete pack.dataset.pointerFocus, { signal })
  let press: { id: number; x: number; y: number; moved: boolean; down: boolean } | undefined
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (event.pointerType !== "touch" || event.isPrimary || (!pointer && !press?.down)) return
      // A pinch can start outside the pack or zoom without cancelling the first pointer.
      const dragging = pointer !== undefined
      releasePointer()
      if (press?.down) {
        press.moved = true
        press.down = false
        if (pack.hasPointerCapture(press.id)) pack.releasePointerCapture(press.id)
      }
      if (outcome === "stopped") void fail("failed")
      else if (dragging) void resetTear()
    },
    { capture: true, passive: true, signal },
  )
  pack.addEventListener(
    "pointerdown",
    (event) => {
      if (event.button !== 0 || !event.isPrimary) return
      const { pointerId, clientX, clientY } = event
      press = { id: pointerId, x: clientX, y: clientY, moved: false, down: true }
      pack.setPointerCapture(pointerId)
    },
    { signal },
  )
  for (const type of ["pointermove", "pointerup", "pointercancel"] as const) {
    pack.addEventListener(
      type,
      (event) => {
        if (press?.id !== event.pointerId) return
        press.moved ||= type === "pointercancel" || moved(press.x, press.y, event)
        if (type === "pointermove") return
        press.down = false
        if (outcome === "stopped") void fail("failed")
      },
      { signal },
    )
  }
  pack.addEventListener(
    "click",
    (event) => {
      // The seal handles its release during the drag. Native activation can come without any pointer events.
      const dragged = event.detail > 0 && press?.moved === true
      press = undefined
      if (dragged || pack.hidden) return
      activate()
      void commit(true)
    },
    { signal },
  )
  skip.addEventListener("click", () => void advance(), { signal })
  closeWait.addEventListener("click", () => void fail("closed"), { signal })
  const escape = () => (longWait ? fail("closed") : advance())
  mute.addEventListener(
    "click",
    () => {
      audio.toggle(!advancing && !["handoff", "error"].includes(phase))
      setAudio()
    },
    { signal },
  )
  dialog.addEventListener(
    "cancel",
    (event) => {
      event.preventDefault()
      void escape()
    },
    { signal },
  )
  dialog.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Tab") {
        const controls = [
          ...dialog.querySelectorAll<HTMLElement>("button, input, textarea, select"),
        ].filter((control) => !control.matches(":disabled") && control.getClientRects().length > 0)
        const index = controls.indexOf(document.activeElement as HTMLButtonElement)
        const next =
          index === -1
            ? event.shiftKey
              ? controls.length - 1
              : 0
            : (index + controls.length + (event.shiftKey ? -1 : 1)) % controls.length
        event.preventDefault()
        controls[next]?.focus({ preventScroll: true })
        return
      }
      if (event.key === "Escape") {
        event.preventDefault()
        if (!event.repeat) void escape()
        return
      }
      if (
        event.repeat &&
        event.target instanceof HTMLButtonElement &&
        (event.key === "Enter" || event.key === " ")
      )
        event.preventDefault()
    },
    { signal },
  )
  preference.addEventListener(
    "change",
    () => {
      if (preference.matches && !["enter", "idle"].includes(phase)) reduceForOpening = true
      dialog.dataset.rm = reduceMotion() ? "1" : "0"
      if (preference.matches) {
        delete dialog.dataset.packFlight
        audio.silence()
        try {
          navigator.vibrate?.(0)
        } catch {}
        sparks.clear()
        light.field.clear()
        tilt.style.transform = ""
        if (phase === "wait") {
          orb.style.opacity = "0"
          guide.hidden = true
          waitControls(true)
          if (unread && !ready) void fail("unread")
        }
        if (phase === "enter") {
          restart()
          bg.style.opacity = drop.style.opacity = "1"
          setPhase("idle")
        } else if (phase === "handoff" && !dialog.open) sequence.abort()
        else if (["tear", "open", "core", "reveal"].includes(phase)) void advance()
      }
      if (["idle", "drag", "returning"].includes(phase)) paintTear()
      light.resume()
    },
    { signal },
  )
  window.addEventListener("resize", layout, { signal })
  setAudio()
  document.body.append(dialog)
  showPack()
  audio.prepare()
  layout()
  if (flyFromOrigin && !fromLight) flight = flightTransform()
  void enter()

  return {
    done: complete.promise,
    unread(this: void, value: boolean) {
      unread = value
      if (unread && longWait && !ready && phase === "wait") void fail("unread")
    },
  }
}
