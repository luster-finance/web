import type { TierId } from "../../gacha/prizes"

export const clamp = (n: number, min = 0, max = 1) => Math.min(max, Math.max(min, n))
export const outCubic = (t: number) => 1 - (1 - t) ** 3
export const spring = (t: number) => 1 - Math.exp(-7.5 * t) * Math.cos(10.5 * t)
export const outBack = (t: number) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2
export const autoTear = (t: number) =>
  t < 0.28 ? 0.18 * outCubic(t / 0.28) : 0.18 + 0.82 * clamp((t - 0.38) / 0.62) ** 2

export const tiers = {
  grail: { hold: 1100, settle: 450, particles: 60, rays: 0.9, halo: 1, vibration: [30, 40, 60] },
  rare: { hold: 800, settle: 150, particles: 25, rays: 0.55, halo: 0.9, vibration: [20] },
  scarce: { hold: 600, settle: 150, particles: 8, rays: 0, halo: 0.75, vibration: [] },
  common: { hold: 600, settle: 150, particles: 8, rays: 0, halo: 0.75, vibration: [] },
} satisfies Record<
  TierId,
  {
    hold: number
    settle: number
    particles: number
    rays: number
    halo: number
    vibration: number[]
  }
>

export function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    const timer = window.setTimeout(finish, ms)
    if (signal.aborted) finish()
    else signal.addEventListener("abort", finish, { once: true })
  })
}

export async function animate(
  element: HTMLElement,
  frames: Keyframe[],
  options: KeyframeAnimationOptions,
  signal: AbortSignal,
) {
  if (signal.aborted) return
  const animation = element.animate(frames, { fill: "forwards", ...options })
  const cancel = () => animation.cancel()
  signal.addEventListener("abort", cancel, { once: true })
  try {
    await animation.finished
    animation.commitStyles()
  } catch {
    // Navigation, motion preferences or another animation can supersede this animation.
  } finally {
    animation.cancel()
    signal.removeEventListener("abort", cancel)
  }
}

export function tween(ms: number, update: (t: number) => void, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const start = performance.now()
    let frame: number
    function finish() {
      cancelAnimationFrame(frame)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    function step(now: number) {
      const t = clamp((now - start) / ms)
      update(t)
      if (t === 1 || signal.aborted) finish()
      else frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    signal.addEventListener("abort", finish, { once: true })
  })
}

export function particles(canvas: HTMLCanvasElement, signal: AbortSignal) {
  const gold = ["#fff4d6", "#f3e3b5", "#e9c877", "#d2a94f"]
  const silver = ["#ffffff", "#eef1f6", "#cfd6e0"]
  type Kind = "spark" | "gold" | "star"
  let ctx: CanvasRenderingContext2D | null = null
  let frame = 0
  let width = 0
  let height = 0
  let previous = 0
  let active: {
    x: number
    y: number
    vx: number
    vy: number
    age: number
    life: number
    color: string
    size: number
    kind: Kind
    twinkle: number
  }[] = []

  function clear() {
    active = []
    cancelAnimationFrame(frame)
    frame = 0
    ctx?.clearRect(0, 0, width, height)
  }
  function step(now: number) {
    const dt = clamp(now - previous, 0, 50)
    previous = now
    if (!ctx) return
    const context = ctx
    context.clearRect(0, 0, width, height)
    const drag = Math.exp(-dt / 900)
    const gravity = (0.00042 * Math.min(width, height)) / 400
    active = active.filter((p) => {
      p.age += dt
      if (p.age >= p.life) return false
      if (p.age < 0) return true
      p.x += p.vx * dt
      p.y += p.vy * dt
      const progress = p.age / p.life
      context.fillStyle = context.strokeStyle = p.color
      if (p.kind === "spark") {
        p.vy += 0.00015 * dt
        context.globalAlpha = (1 - progress) ** 1.5
        context.fillRect(p.x, p.y, p.size * 1.8, p.size)
      } else if (p.kind === "star") {
        const radius = p.size * Math.sin(Math.PI * progress)
        context.globalAlpha = 0.95
        context.beginPath()
        for (let point = 0; point < 8; point++) {
          const distance = point % 2 ? radius * 0.2 : radius
          const angle = (point * Math.PI) / 4
          context.lineTo(p.x + Math.cos(angle) * distance, p.y + Math.sin(angle) * distance)
        }
        context.fill()
      } else {
        p.vx *= drag
        p.vy = p.vy * drag + gravity * dt
        context.globalAlpha =
          (1 - progress) ** 1.2 * (0.6 + 0.4 * Math.sin(p.twinkle + p.age * 0.02))
        context.beginPath()
        context.arc(p.x, p.y, p.size, 0, Math.PI * 2)
        context.fill()
        context.lineWidth = p.size * 0.9
        context.beginPath()
        context.moveTo(p.x, p.y)
        context.lineTo(p.x - p.vx * 26, p.y - p.vy * 26)
        context.stroke()
      }
      return true
    })
    context.globalAlpha = 1
    frame = active.length ? requestAnimationFrame(step) : 0
  }
  signal.addEventListener("abort", clear, { once: true })
  return {
    clear,
    resize(w: number, h: number) {
      clear()
      ctx = null
      width = w
      height = h
    },
    emit(x: number, y: number, count: number, kind: Kind, coinSize = 0) {
      if (signal.aborted || !width || !height) return
      if (!ctx) {
        const scale = Math.min(devicePixelRatio || 1, 2)
        canvas.width = Math.round(width * scale)
        canvas.height = Math.round(height * scale)
        ctx = canvas.getContext("2d")
        ctx?.setTransform(scale, 0, 0, scale, 0, 0)
      }
      if (!ctx) return
      ctx.globalCompositeOperation = kind === "spark" ? "source-over" : "lighter"
      ctx.lineCap = "round"
      const scale = Math.min(width, height) / 400
      for (let i = 0; i < count; i++) {
        if (kind === "star") {
          const angle = (i / count) * Math.PI * 2 + Math.random() * 0.5
          const distance = coinSize * (0.58 + Math.random() * 0.3)
          active.push({
            x: x + Math.cos(angle) * distance,
            y: y + Math.sin(angle) * distance * 0.92,
            vx: 0,
            vy: -0.008,
            age: -i * 70 - Math.random() * 120,
            life: 900 + Math.random() * 600,
            size: 5 + Math.random() * 7,
            color: silver[Math.floor(Math.random() * silver.length)]!,
            kind,
            twinkle: 0,
          })
          continue
        }
        const angle = Math.random() * Math.PI * 2
        const spark = kind === "spark"
        const speed = spark
          ? 0.1 * (0.25 + Math.random())
          : (0.1 + Math.random() ** 1.6 * 0.8) * scale
        active.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - (spark ? 0.055 : 0.1 * scale),
          age: 0,
          life: spark ? 250 + Math.random() * 220 : 800 + Math.random() * 1100,
          size: spark ? 1 + Math.random() * 1.7 : 0.9 + Math.random() * 2.2,
          color: gold[Math.floor(Math.random() * gold.length)]!,
          kind,
          twinkle: spark ? 0 : Math.random() * 6.28,
        })
      }
      if (!frame) {
        previous = performance.now()
        frame = requestAnimationFrame(step)
      }
    },
  }
}

export function revealBell(ctx: AudioContext, tier: TierId) {
  const output = ctx.createGain()
  output.connect(ctx.destination)
  const at = ctx.currentTime + 0.005
  const bells =
    tier === "grail"
      ? [261.63, 329.63, 392, 523.25, 659.25, 783.99]
      : tier === "rare"
        ? [440, 659.25]
        : [523.25]

  function tone(frequency: number, delay: number, volume = 0.06) {
    const start = at + delay
    const end = start + 0.63
    const floor = 0.001
    const attack = 0.009
    const onset = 0.001
    const release = 0.001
    const decay = end - start - attack
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = "triangle"
    osc.frequency.setValueAtTime(frequency, start)
    gain.gain.setValueAtTime(0, start)
    gain.gain.linearRampToValueAtTime(floor * (volume / floor) ** (onset / attack), start + onset)
    gain.gain.exponentialRampToValueAtTime(volume, start + attack)
    gain.gain.exponentialRampToValueAtTime(
      volume * (floor / volume) ** ((decay - release) / decay),
      end - release,
    )
    gain.gain.linearRampToValueAtTime(0, end)
    osc.connect(gain).connect(output)
    osc.start(start)
    osc.stop(end)
  }

  bells.forEach((frequency, i) => tone(frequency, i * 0.085))
  if (tier === "grail") [523.25, 659.25, 783.99, 1046.5].forEach((f) => tone(f, 0.53, 0.045))
  if (tier === "scarce") tone(1046.5, 0, 0.026)

  return async () => {
    try {
      const now = ctx.currentTime
      output.gain.setValueAtTime(1, now)
      output.gain.linearRampToValueAtTime(0, now + 0.01)
      await new Promise<void>((resolve) => setTimeout(resolve, 30))
      output.disconnect()
    } catch {}
  }
}
