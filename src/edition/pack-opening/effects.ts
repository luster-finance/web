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
    star: boolean
  }[] = []

  function clear() {
    active = []
    cancelAnimationFrame(frame)
    frame = 0
    ctx?.clearRect(0, 0, width, height)
  }
  function step(now: number) {
    const dt = clamp((now - previous) / 1000, 0, 0.05)
    previous = now
    if (!ctx) return
    ctx.clearRect(0, 0, width, height)
    active = active.filter((p) => {
      p.age += dt
      if (p.age >= p.life) return false
      p.x += p.vx * dt
      p.y += p.vy * dt
      p.vy += 150 * dt
      ctx!.globalAlpha = (1 - p.age / p.life) ** 1.5
      ctx!.fillStyle = p.color
      if (p.star) {
        ctx!.fillRect(p.x - p.size / 4, p.y - p.size, p.size / 2, p.size * 2)
        ctx!.fillRect(p.x - p.size, p.y - p.size / 4, p.size * 2, p.size / 2)
      } else ctx!.fillRect(p.x, p.y, p.size * 1.8, p.size)
      return true
    })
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
    emit(x: number, y: number, count: number, kind: "spark" | "gold" | "silver") {
      if (signal.aborted || !width || !height) return
      if (!ctx) {
        const scale = Math.min(devicePixelRatio || 1, 2)
        canvas.width = Math.round(width * scale)
        canvas.height = Math.round(height * scale)
        ctx = canvas.getContext("2d")
        ctx?.setTransform(scale, 0, 0, scale, 0, 0)
      }
      if (!ctx) return
      for (let i = 0; i < count; i++) {
        const angle = Math.random() * Math.PI * 2
        const speed = (kind === "spark" ? 100 : 270) * (0.25 + Math.random())
        active.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 55,
          age: 0,
          life: kind === "spark" ? 0.25 + Math.random() * 0.22 : 0.65 + Math.random() * 0.65,
          color:
            kind === "silver" ? "#eef1f6" : ["#fff4d6", "#f3e3b5", "#e9c877", "#d2a94f"][i % 4],
          size: 1 + Math.random() * (kind === "spark" ? 1.7 : 3.6),
          star: kind === "silver",
        })
      }
      if (!frame) {
        previous = performance.now()
        frame = requestAnimationFrame(step)
      }
    },
  }
}

const soundKey = "luster-pack-audio"
export function sound() {
  let enabled = true
  try {
    enabled = localStorage.getItem(soundKey) !== "off"
  } catch {}
  let context: AudioContext | undefined

  function play(callback: (ctx: AudioContext, at: number) => void) {
    if (enabled && context?.state === "running") {
      try {
        callback(context, context.currentTime + 0.005)
      } catch {}
    }
  }
  function tone(
    ctx: AudioContext,
    at: number,
    from: number,
    to: number,
    duration: number,
    volume: number,
  ) {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = "triangle"
    osc.frequency.setValueAtTime(from, at)
    osc.frequency.exponentialRampToValueAtTime(to, at + duration)
    gain.gain.setValueAtTime(0.001, at)
    gain.gain.exponentialRampToValueAtTime(volume, at + 0.009)
    gain.gain.exponentialRampToValueAtTime(0.001, at + duration)
    osc.connect(gain).connect(ctx.destination)
    osc.start(at)
    osc.stop(at + duration)
  }

  return {
    get enabled() {
      return enabled
    },
    toggle() {
      enabled = !enabled
      try {
        localStorage.setItem(soundKey, enabled ? "on" : "off")
      } catch {}
      if (!enabled) void context?.suspend().catch(() => {})
    },
    activate() {
      if (!enabled) return
      try {
        context ??= new AudioContext()
        if (context.state !== "running") void context.resume().catch(() => {})
      } catch {}
    },
    silence() {
      void context?.suspend().catch(() => {})
    },
    close() {
      void context?.close().catch(() => {})
    },
    tear(progress: number, speed: number) {
      play((ctx, at) => {
        const duration = 0.03 + 0.02 * clamp(speed)
        const sample = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * duration), ctx.sampleRate)
        const data = sample.getChannelData(0)
        for (let i = 0; i < data.length; i++)
          data[i] = (Math.random() * 2 - 1) * (1 - i / data.length)
        const noise = ctx.createBufferSource()
        const band = ctx.createBiquadFilter()
        const gain = ctx.createGain()
        band.type = "bandpass"
        band.frequency.value = 1700 + progress * 2700 + clamp(speed) * 1600
        gain.gain.value = 0.12
        noise.buffer = sample
        noise.connect(band).connect(gain).connect(ctx.destination)
        noise.start(at)
        tone(ctx, at, 470 + 520 * progress, 190, duration, 0.015)
      })
    },
    reveal(tier: TierId) {
      play((ctx, at) => {
        const bells =
          tier === "grail"
            ? [261.63, 329.63, 392, 523.25, 659.25, 783.99]
            : tier === "rare"
              ? [440, 659.25]
              : [523.25]
        function bell(frequency: number, delay: number, volume = 0.06) {
          tone(ctx, at + delay, frequency, frequency, 0.63, volume)
        }
        bells.forEach((frequency, i) => bell(frequency, i * 0.085))
        if (tier === "grail") [523.25, 659.25, 783.99, 1046.5].forEach((f) => bell(f, 0.53, 0.045))
        if (tier === "scarce") bell(1046.5, 0, 0.026)
      })
    },
  }
}
