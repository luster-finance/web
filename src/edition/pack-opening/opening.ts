import { h } from "../../ui"
import type { PackCard, PackResult } from "../pack-reveal"
import type { Sheet } from "../sheet"
import {
  animate,
  autoTear,
  clamp,
  outBack,
  outCubic,
  particles,
  sound,
  spring,
  tiers,
  tween,
  wait,
} from "./effects"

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
  art: () => Promise<HTMLImageElement | null>
  decoded: Promise<HTMLImageElement | null>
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

export function playOpening(
  id: string,
  result: Promise<PackResult | null>,
  show: (card: PackCard) => Sheet | undefined,
  ownerSignal: AbortSignal,
  isCurrent: () => boolean,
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
  const audio = sound()
  let phase: Phase = "enter"
  let suspended = false
  let advancing = false
  let torn = false
  // Once reduced motion applies to a tear, keep it through that opening.
  let reduceForOpening = false
  const reduceMotion = () => reduceForOpening || preference.matches

  const bg = div("bg")
  const halo = div("halo")
  const rays = div("rays", ornament("r1"), ornament("r2"))
  const ring = div("ring")
  const glow = div("glowset", halo, rays, ring)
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
  const scene = div("scene", drop)
  const white = ornament("orb-white")
  const tinted = ornament("orb-tier")
  const orb = div(
    "orb",
    div("orb-pulse", white, tinted, ornament("orb-wisp")),
    ornament("orb-wait"),
  )
  const sweep = ornament("sweep")
  const glint = ornament("glint")
  const coinFx = div("coin-fx", glint, sweep)
  const spin = div("coin-spin", coinFx)
  const coin = div("coin-pos", spin)
  const burstCanvas = h("canvas", { className: "fx" })
  const flash = div("flash")
  const hint = h("p", { className: "hint", id: "pack-opening-hint" }, "Swipe right to open")
  const waiting = h(
    "p",
    { className: "wait", role: "status", hidden: true },
    "Checking your result…",
  )
  const open = h("button", { type: "button", className: "pill ghost open" }, "Open")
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
  const dialog = h(
    "dialog",
    {
      className: "pack-opening",
      ariaLabel: "Open your pack",
      "aria-describedby": canOpen ? hint.id : undefined,
      tabIndex: -1,
      dataset: {
        openingId: id,
        phase,
        rm: reduceMotion() ? "1" : "0",
        sway: touch ? "1" : "0",
      },
    },
    bg,
    glow,
    ambient,
    pillar,
    scene,
    orb,
    coin,
    burstCanvas,
    flash,
    canOpen && hint,
    waiting,
    mute,
    canOpen && skip,
    canOpen && open,
  )
  for (const item of [bg, glow, ambient, pillar, scene, orb, coin, burstCanvas, flash])
    item.setAttribute("aria-hidden", "true")
  const sparks = particles(sparkCanvas, signal)
  const burst = particles(burstCanvas, signal)

  let width = 0
  let tearY = 0
  let jagged: { x: number; y: number }[] = []
  let progress = 0
  let flapAngle = 0
  let tooth = 0
  let nextVibration = 0.08
  let pointer:
    | {
        id: number
        x: number
        y: number
        current: number
        last: number
        time: number
        speed: number
        target: number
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
  let outcome: "pending" | "confirmed" | "stopped" = "pending"

  function setPhase(value: Phase) {
    phase = value
    if (value === "idle") reduceForOpening = false
    else if (value === "drag" || value === "tear" || value === "skip")
      reduceForOpening ||= preference.matches
    dialog.dataset.phase = value
    dialog.dataset.rm = reduceMotion() ? "1" : "0"
    const opening = canOpen && (value === "enter" || value === "idle")
    if (!opening && document.activeElement === open) dialog.focus({ preventScroll: true })
    hint.hidden = open.hidden = !opening
    if (opening) dialog.setAttribute("aria-describedby", hint.id)
    else dialog.removeAttribute("aria-describedby")
    waiting.hidden = value !== "wait"
    if (advancing || ["handoff", "error"].includes(value)) {
      if (document.activeElement === skip) dialog.focus({ preventScroll: true })
      skip.disabled = true
    }
  }

  function setAudio() {
    mute.setAttribute("aria-pressed", String(audio.enabled))
  }

  function showPack() {
    const gutter = innerWidth - document.documentElement.getBoundingClientRect().width
    document.body.style.setProperty("--pack-scrollbar-gutter", `${gutter}px`)
    dialog.showModal()
    dialog.focus({ preventScroll: true })
  }

  function cleanup() {
    if (signal.aborted) return
    lifetime.abort()
    sequence.abort()
    cancelAnimationFrame(frame)
    audio.close()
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
    const amplitude = clamp(width * 0.011, 1.6, 4)
    dialog.style.setProperty("--ty", `${tearY.toFixed(0)}px`)
    dialog.style.setProperty(
      "--wait-top",
      `${(orbCenter() + orb.offsetWidth / 2 + 22).toFixed(1)}px`,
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
    burst.resize(dialog.clientWidth, dialog.clientHeight)
    paintTear()
  }

  const orbCenter = () => scene.offsetTop + tearY - clamp(dialog.clientHeight * 0.07, 40, 80)
  const orbTransform = (y: number, scale: number) =>
    `${translate(0, y - orb.offsetWidth / 2)} scale(${scale.toFixed(3)})`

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
    flap.style.transform = `${translate(hinge + fly * width * 0.28, tearY - fly * width * 0.9)} rotate(${(reduced ? 0 : flapAngle + flight * 150).toFixed(2)}deg) scaleY(${Math.max(0.05, Math.abs(flip)).toFixed(3)})`
    flap.style.opacity = String(
      peeled ? (reduced ? 0.3 : 1) * (1 - clamp((flight - 0.55) / 0.45)) : 0,
    )
    front.style.opacity = flip >= 0 ? "1" : "0"
    back.style.opacity = flip < 0 ? "1" : "0"
    const light = reduced ? 0 : progress
    const mask = `scaleX(${Math.max(0.001, x / width).toFixed(3)})`
    for (const node of [leak, mouth, spill]) {
      node.style.transform = mask
      node.style.opacity = String(clamp(light * 1.5))
    }
    ambient.style.opacity = String(light * 0.8)
    tip.style.transform = translate(x, tearY)
    tip.style.opacity = String(!reduced && peeled && flight === 0 && progress < 1 ? 0.75 : 0)
    fringe.style.opacity = String(light)
    rim.style.opacity = String(0.8 * (1 - clamp(progress * 25)))
    guide.style.opacity = String(1 - clamp(progress * 10))
    sheen.style.opacity = String(1 - clamp(progress * 25))
  }

  function vibration(pattern: number | number[]) {
    if (!reduceMotion() && !suspended) {
      try {
        navigator.vibrate?.(pattern)
      } catch {}
    }
  }

  function tear(next: number, speed = 0) {
    progress = clamp(next)
    if (!reduceMotion() && !suspended) {
      const x = progress * width
      let ticks = 0
      while (tooth < jagged.length && jagged[tooth].x < x) {
        tooth++
        ticks++
      }
      if (ticks) {
        audio.tear(progress, speed)
        sparks.emit(x + width * 0.4, tearY + width, Math.min(6, ticks * 2), "spark")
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
      tear(pointer.target, pointer.speed)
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
    if (!reduceMotion() && !suspended) audio.activate()
  }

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
      if (phase === "returning") restart()
      activate()
      const { clientX: x, clientY: y, pointerId } = event
      pointer = {
        id: pointerId,
        x: x - progress * width,
        y,
        current: y,
        last: x,
        time: event.timeStamp,
        speed: 0,
        target: progress,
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
    },
    { signal },
  )
  function release(event: PointerEvent) {
    if (!pointer || event.pointerId !== pointer.id) return
    const cancelled = event.type !== "pointerup"
    const next = cancelled ? progress : clamp((event.clientX - pointer.x) / width)
    const tap =
      !cancelled &&
      Math.abs(event.clientX - pointer.x) < 8 &&
      Math.abs(event.clientY - pointer.y) < 8
    const flick =
      !cancelled && event.timeStamp - pointer.time <= 90 && pointer.speed > 1.2 && next >= 0.5
    releasePointer()
    if (!cancelled) tear(next)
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
    const stage = restart()
    const from = progress
    await tween(
      320,
      (t) => {
        progress = t === 1 ? 0 : from * Math.exp(-14 * t) * (1 + 14 * t)
        flapAngle *= 1 - t
        paintTear()
      },
      stage,
    )
    if (!stage.aborted) setPhase("idle")
  }
  async function enter() {
    const stage = sequence.signal
    void animate(bg, opacity(0, 1), { duration: 200 }, stage)
    if (reduceMotion()) await animate(drop, opacity(0, 1), { duration: 220 }, stage)
    else {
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
    if (!["enter", "idle", "drag", "returning"].includes(phase) || outcome === "stopped") return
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
    setPhase("open")
    if (outcome === "confirmed") vibration(14)
    if (reduceMotion()) await animate(flap, opacity(0.3, 0), { duration: 220 }, stage)
    else {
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
      await tween(500, paintTear, stage)
    }
    if (stage.aborted) return

    setPhase("core")
    const reduced = reduceMotion()
    const y = orbCenter()
    void animate(
      drop,
      reduced
        ? opacity(1, 0)
        : sampled((t) => ({
            opacity: 1 - t ** 2,
            transform: translate(0, t ** 3 * dialog.clientHeight * 0.42),
          })),
      { duration: reduced ? 300 : 620 },
      stage,
    )
    for (const node of [ambient, pillar])
      void animate(node, opacity(1, 0), { duration: 520 }, stage)
    const rise = animate(
      orb,
      reduced
        ? [{ opacity: 0 }, { opacity: 1 }]
        : sampled((t) => ({
            opacity: Math.min(1, t * 3),
            transform: orbTransform(
              scene.offsetTop + tearY + 6 + (y - scene.offsetTop - tearY - 6) * outCubic(t),
              0.22 + 0.78 * outBack(t),
            ),
          })),
      { duration: reduced ? 300 : 700 },
      stage,
    )
    if (reduced) orb.style.transform = orbTransform(y, 1)
    await wait(reduced ? 0 : 280, stage)
    if (!ready) await rise
    await reveal(stage, rise)
  }

  async function getResult(stage: AbortSignal) {
    if (!ready && !stage.aborted) {
      setPhase("wait")
      await prepared
    }
    if (stage.aborted || !ready) return null
    if (phase === "wait") void animate(waiting, opacity(1, 0), { duration: 180 }, stage)
    return ready
  }

  async function reveal(stage: AbortSignal, rise: Promise<void>) {
    const prize = await getResult(stage)
    if (!prize || stage.aborted) return
    const { art, tier } = prize
    setPhase("core")
    if (tier) dialog.dataset.tier = tier
    const effect = tiers[tier ?? "common"]
    await Promise.all([
      animate(tinted, opacity(0, 1), { duration: reduceMotion() ? 200 : 360 }, stage),
      animate(white, opacity(1, 0.15), { duration: 360 }, stage),
      rise,
    ])
    await wait(effect.settle, stage)
    if (stage.aborted) return
    const image = await art()
    if (stage.aborted) return
    if (!image) return handoff(prize, null, stage)
    setPhase("reveal")
    const source = placeCoin(image)
    if (!reduceMotion() && !suspended) {
      audio.reveal(tier ?? "common")
      if (effect.vibration.length) vibration(effect.vibration)
    }
    if (reduceMotion()) {
      void animate(orb, opacity(1, 0), { duration: 250 }, stage)
      await animate(coin, opacity(0, 1), { duration: 350 }, stage)
    } else {
      const dy = orbCenter() - coin.offsetTop
      void animate(
        orb,
        [
          { opacity: 1, transform: orbTransform(orbCenter(), 1) },
          {
            opacity: 0,
            transform: orbTransform(orbCenter(), 2.6),
          },
        ],
        { duration: 320, easing: cubicOut },
        stage,
      )
      const gold = effect.rays > 0
      const center = dialog.clientWidth / 2
      if (gold) burst.emit(center, orbCenter(), effect.particles, "gold")
      else burst.emit(center, coin.offsetTop, effect.particles, "star", coin.offsetWidth)
      void animate(halo, opacity(0, effect.halo), { duration: 420 }, stage)
      void animate(rays, opacity(0, effect.rays), { duration: 420 }, stage)
      if (tier === "grail") {
        void animate(
          ring,
          [
            { opacity: 1, transform: "scale(.25)" },
            { opacity: 0, transform: "scale(3.45)" },
          ],
          { duration: 750, easing: cubicOut },
          stage,
        )
        void animate(flash, opacity(0.28, 0), { duration: 160 }, stage)
      }
      void animate(
        coin,
        sampled((t) => ({
          opacity: Math.min(1, (t * 760) / 180),
          transform: `${translate(0, dy * (1 - outCubic(t)))} scale(${(0.26 + 0.74 * outBack(t)).toFixed(3)})`,
        })),
        { duration: 760 },
        stage,
      )
      void animate(
        glint,
        sampled((t) => ({ opacity: 0.55 * Math.abs(Math.sin(3 * Math.PI * (1 - t) ** 4)) ** 6 })),
        { duration: 1200 },
        stage,
      )
      await animate(
        spin,
        sampled((t) => ({
          transform: `perspective(700px) rotateY(${(540 * (1 - t) ** 4).toFixed(2)}deg)`,
        })),
        { duration: 1200 },
        stage,
      )
      if (!stage.aborted && gold)
        void animate(
          sweep,
          [
            { transform: "translateX(-180%) skewX(-18deg)" },
            { transform: "translateX(330%) skewX(-18deg)" },
          ],
          { duration: 560 },
          stage,
        )
    }
    await wait(effect.hold, stage)
    if (!stage.aborted) await handoff(prize, source, stage)
  }

  function placeCoin(image: HTMLImageElement) {
    const copy = image.cloneNode(false) as HTMLImageElement
    spin.querySelector("img")?.remove()
    spin.prepend(copy)
    coinFx.style.setProperty("--coin-img", `url("${image.src}")`)
    return copy
  }

  async function handoff(
    prize: PreparedPrize,
    source: HTMLImageElement | null,
    stage: AbortSignal,
  ) {
    if (stage.aborted || suspended) {
      if (!stage.aborted) suspendedResult = () => void handoff(prize, source, stage)
      return
    }
    const { card, decoded } = prize
    setPhase("handoff")
    const reduced = reduceMotion()
    if (reduced)
      await animate(
        coin,
        opacity(Number(getComputedStyle(coin).opacity), 0),
        { duration: 180 },
        stage,
      )
    if (stage.aborted) return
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
    resultDialog.dataset.packHandoff = ""
    content.inert = true
    if (controls) controls.inert = true
    if (close) close.disabled = true
    resultDialog.tabIndex = -1
    resultDialog.focus({ preventScroll: true })
    const resultKeys = new AbortController()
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
      { capture: true, signal: resultKeys.signal },
    )
    resultDialog.addEventListener("close", () => resultKeys.abort(), { once: true })
    dialog.close()
    if (before && target && !reduced) {
      const after = target.getBoundingClientRect()
      const flight = target.cloneNode(false) as HTMLImageElement
      cover.append(flight)
      Object.assign(flight.style, {
        left: `${after.x}px`,
        top: `${after.y}px`,
        width: `${after.width}px`,
        height: `${after.height}px`,
      })
      void animate(
        flight,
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
    const duration = reduced ? 300 : 400
    void animate(
      cover,
      [{ backgroundColor: "#16140f" }, { backgroundColor: "transparent" }],
      { duration, easing: cubicInOut },
      stage,
    )
    await animate(
      content,
      opacity(0, 1),
      { delay: reduced ? 0 : 140, duration: reduced ? 300 : 320, easing: cubicOut },
      stage,
    )
    // Restore the real image and controls together after the flying image reaches its layout box.
    resultKeys.abort()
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
    advancing = true
    const stage = restart()
    setPhase("skip")
    delete dialog.dataset.tier
    releasePointer()
    sparks.clear()
    burst.clear()
    audio.silence()
    async function fade(node: HTMLElement) {
      await animate(
        node,
        opacity(Number(getComputedStyle(node).opacity), 0),
        { duration: 180 },
        stage,
      )
    }
    const exit = Promise.all([scene, flash, ambient, pillar, glow, coin, orb].map(fade))
    const indicator = new AbortController()
    const pending = AbortSignal.any([stage, indicator.signal])
    void wait(350, pending).then(() => {
      if (pending.aborted) return
      // The outgoing fade may still be running when the waiting light takes over.
      for (const animation of orb.getAnimations()) animation.cancel()
      orb.style.transform = orbTransform(orbCenter(), 1)
      tinted.style.opacity = "0"
      white.style.opacity = orb.style.opacity = "1"
      setPhase("wait")
    })
    await prepared
    const prize = ready
    const image = await prize?.art()
    indicator.abort()
    await exit
    if (!prize || stage.aborted) return
    if (!waiting.hidden) await Promise.all([fade(orb), fade(waiting)])
    if (stage.aborted) return
    setPhase("skip")
    let source: HTMLImageElement | null = null
    if (image) {
      source = placeCoin(image)
      spin.style.transform = coin.style.transform = "none"
      await animate(coin, opacity(0, 1), { duration: reduceMotion() ? 350 : 160 }, stage)
    }
    await handoff(prize, source, stage)
  }

  async function fail() {
    if (signal.aborted) return
    const stage = restart()
    const wasWaiting = !waiting.hidden
    setPhase("error")
    if (wasWaiting) waiting.hidden = false
    releasePointer()
    audio.silence()
    sparks.clear()
    burst.clear()
    const fade = (node: HTMLElement) =>
      animate(node, opacity(Number(getComputedStyle(node).opacity), 0), { duration: 180 }, stage)
    if (!torn) await fade(dialog)
    else await Promise.all([scene, ambient, pillar, glow, coin, orb, waiting, flash].map(fade))
    cleanup()
  }

  const prepared = result.then((value) => {
    if (signal.aborted) return
    if (!value) {
      outcome = "stopped"
      void fail()
      return
    }
    outcome = "confirmed"
    const card = value.renderCard()
    const image = card.content.querySelector<HTMLImageElement>("img")
    let decodedArt: HTMLImageElement | null = null
    const decoded = image
      ? image.decode().then(
          () => {
            decodedArt = image
            return image
          },
          () => null,
        )
      : Promise.resolve(null)
    const bounded = Promise.race([decoded, wait(artDeadlineMs, signal).then(() => null)])
    // Art can finish while the user still has an intact pack on screen.
    ready = {
      card,
      art: () => bounded.then((value) => value ?? decodedArt),
      decoded,
      tier: value.tier,
    }
  })

  open.addEventListener(
    "click",
    () => {
      activate()
      void commit(true)
    },
    { signal },
  )
  skip.addEventListener("click", () => void advance(), { signal })
  mute.addEventListener(
    "click",
    () => {
      audio.toggle()
      activate()
      setAudio()
    },
    { signal },
  )
  dialog.addEventListener(
    "cancel",
    (event) => {
      event.preventDefault()
      void advance()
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
        if (!event.repeat) void advance()
        return
      }
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
        return
      if (event.key !== "Enter" && event.key !== " ") return
      if (event.repeat || !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault()
        if (!event.repeat) {
          activate()
          void commit(true)
        }
      }
    },
    { signal },
  )
  preference.addEventListener(
    "change",
    () => {
      if (preference.matches && !["enter", "idle"].includes(phase)) reduceForOpening = true
      dialog.dataset.rm = reduceMotion() ? "1" : "0"
      if (preference.matches) {
        audio.silence()
        try {
          navigator.vibrate?.(0)
        } catch {}
        sparks.clear()
        burst.clear()
        tilt.style.transform = ""
        if (phase === "enter") {
          restart()
          bg.style.opacity = drop.style.opacity = "1"
          setPhase("idle")
        } else if (phase === "handoff" && !dialog.open) sequence.abort()
        else if (["tear", "open", "core", "reveal"].includes(phase)) void advance()
      }
      if (["idle", "drag", "returning"].includes(phase)) paintTear()
    },
    { signal },
  )
  window.addEventListener("resize", layout, { signal })
  setAudio()
  document.body.append(dialog)
  showPack()
  layout()
  void enter()

  let suspendedResult: (() => void) | undefined
  return {
    finished: complete.promise,
    setSuspended(value: boolean) {
      if (signal.aborted || suspended === value) return
      suspended = value
      if (value) {
        releasePointer()
        if (phase === "drag") void resetTear()
        dialog.close()
      } else {
        showPack()
        suspendedResult?.()
        suspendedResult = undefined
      }
    },
  }
}
